package app.agentapproval.phone;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.SystemClock;
import java.io.IOException;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Stays connected to the computer and notifies you when Kiro needs an answer. */
public final class LinkService extends Service {
    private static final int STATUS = 1, ASK = 2, READ_MS = 60000;
    private State state;
    private NotificationManager notes;
    private PowerManager.WakeLock awake;
    private Client client;
    private volatile boolean stopped;
    private boolean started;
    private final Object bell = new Object();
    private boolean rung;
    private Set<String> known = new HashSet<>();
    private long lostAt;
    private String statusText = "";

    static void start(Context c) {
        try { c.startForegroundService(new Intent(c, LinkService.class)); } catch (IllegalStateException e) { /* opening the app starts it */ }
    }

    private final ConnectivityManager.NetworkCallback network = new ConnectivityManager.NetworkCallback() {
        @Override public void onAvailable(Network n) { ring(); }
        @Override public void onLost(Network n) { new Thread(() -> client.hangUp()).start(); ring(); }
    };

    @Override public IBinder onBind(Intent i) { return null; }

    @Override public void onCreate() {
        state = State.get(this);
        notes = getSystemService(NotificationManager.class);
        awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "agentapproval:link");
        awake.setReferenceCounted(false);
        NotificationChannel quiet = new NotificationChannel("status", "Connection", NotificationManager.IMPORTANCE_LOW);
        quiet.setShowBadge(false);
        NotificationChannel ask = new NotificationChannel("ask", "Approvals", NotificationManager.IMPORTANCE_HIGH);
        ask.enableVibration(true);
        notes.createNotificationChannel(quiet);
        notes.createNotificationChannel(ask);
    }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        try {
            Notification n = status(statusText.isEmpty() ? "Connecting to your computer" : statusText);
            if (Build.VERSION.SDK_INT >= 29) startForeground(STATUS, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            else startForeground(STATUS, n);
        } catch (RuntimeException e) { // Android does not allow it at this moment
            stopSelf();
            return START_NOT_STICKY;
        }
        if (state.computer == null) { stopSelf(); return START_NOT_STICKY; }
        awake.acquire(15000);
        if (!started) {
            started = true;
            client = state.client();
            getSystemService(ConnectivityManager.class).registerNetworkCallback(new NetworkRequest.Builder()
                .addTransportType(NetworkCapabilities.TRANSPORT_WIFI).addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(), network);
            new Thread(this::stayConnected, "link").start();
        } else ring();
        return START_STICKY;
    }

    @Override public void onDestroy() {
        stopped = true;
        if (started) {
            getSystemService(ConnectivityManager.class).unregisterNetworkCallback(network);
            new Thread(() -> client.hangUp()).start();
        }
        alarm(false);
        ring();
        notes.cancel(ASK);
        if (awake.isHeld()) awake.release();
    }

    private void ring() { synchronized (bell) { rung = true; bell.notifyAll(); } }

    private void stayConnected() {
        int tries = 0;
        while (!stopped) {
            Computer c = state.computer;
            if (c == null) return;
            synchronized (bell) { rung = false; }
            boolean wifi = State.homeNetwork(this) != null;
            boolean got = false;
            if (wifi) {
                for (String h : c.hosts) if (!stopped && (got = listen(c, h))) break;
                if (!got && !stopped && state.computer == c) {
                    String[] at = Client.find(c, c.port, s -> { Network n = State.homeNetwork(this); if (n != null) n.bindSocket(s); });
                    if (at != null) got = listen(c.at(at[0], Integer.parseInt(at[1])), at[0]);
                }
            }
            if (stopped) return;
            tries = got ? 0 : tries + 1;
            state.main.post(() -> { if (!stopped) lost(wifi); });
            synchronized (bell) {
                long wait = !wifi ? 10 * 60000 : tries < 3 ? 3000 : tries < 10 ? 15000 : 60000;
                try { if (!rung) bell.wait(wait); } catch (InterruptedException e) { return; }
            }
        }
    }

    /** Returns true if it was connected for a while, even if the connection has ended since. */
    private boolean listen(Computer c, String h) {
        boolean[] got = new boolean[1];
        try {
            client.lines(c, h, "GET", "/stream", null, READ_MS, line -> {
                if (stopped) throw new IOException("Stopped");
                JSONObject o;
                try { o = new JSONObject(line); } catch (JSONException e) { throw new IOException(e); }
                if (!"view".equals(o.optString("type"))) return;
                awake.acquire(5000);
                boolean first = !got[0];
                got[0] = true;
                state.main.post(() -> { if (!stopped) show(o, first, c, h); });
            });
        } catch (Client.Refused e) {
            if (e.code == 401) state.main.post(() -> { if (!stopped) state.forget("This phone was removed on the computer. Scan a new code to pair it again."); });
        } catch (IOException e) { /* not there, or the connection dropped */ }
        return got[0];
    }

    private void show(JSONObject v, boolean first, Computer c, String h) {
        if (state.computer == null) return; // forgotten meanwhile
        if (first) {
            state.host = h;
            if (!h.equals(state.computer.hosts.get(0)) || c.port != state.computer.port) state.save(c.at(h, c.port));
            lostAt = 0;
            alarm(false);
            setStatus("Connected to " + c.name);
        }
        state.view = v;
        state.skew = v.optLong("now") - System.currentTimeMillis();
        state.wifi = true;
        if (first) state.setConnected(true); else state.changed();
        JSONArray a = state.approvals();
        Set<String> ids = new HashSet<>();
        boolean fresh = false;
        for (int i = 0; i < a.length(); i++) { String id = a.optJSONObject(i).optString("id"); ids.add(id); fresh |= !known.contains(id); }
        boolean changed = !ids.equals(known);
        known = ids;
        if (ids.isEmpty()) notes.cancel(ASK);
        else if (changed && !(state.visible && !fresh)) ask(a, fresh);
    }

    private void lost(boolean wifi) {
        long t = SystemClock.elapsedRealtime();
        if (lostAt == 0) lostAt = t;
        if (t - lostAt > 90000) notes.cancel(ASK); // it may have been answered or expired by now
        state.wifi = wifi;
        state.setConnected(false);
        Computer c = state.computer;
        setStatus(!wifi ? "Not on Wi-Fi. Approvals wait on your computer." : "Can't reach " + (c == null ? "your computer" : c.name) + ". Approvals wait there.");
        alarm(true);
    }

    /** While disconnected, wakes a sleeping phone now and then to try again. */
    private void alarm(boolean on) {
        AlarmManager am = getSystemService(AlarmManager.class);
        PendingIntent p = PendingIntent.getForegroundService(this, 1, new Intent(this, LinkService.class), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        if (on) am.setAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, SystemClock.elapsedRealtime() + 10 * 60000, p);
        else am.cancel(p);
    }

    private PendingIntent open() {
        return PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }

    private Notification status(String text) {
        return new Notification.Builder(this, "status").setSmallIcon(R.drawable.ic_phone).setContentTitle(text).setContentIntent(open())
            .setOngoing(true).setShowWhen(false).setVisibility(Notification.VISIBILITY_PUBLIC).build();
    }

    private void setStatus(String text) {
        if (text.equals(statusText)) return;
        statusText = text;
        notes.notify(STATUS, status(text));
    }

    /** Shows only the project name. The command itself is shown after you unlock and open the app. */
    private void ask(JSONArray a, boolean alert) {
        String project = a.optJSONObject(0).optString("project");
        String text = a.length() == 1 ? project : a.length() + " waiting, oldest in " + project;
        notes.notify(ASK, new Notification.Builder(this, "ask").setSmallIcon(R.drawable.ic_hand).setContentTitle("Kiro needs your approval").setContentText(text)
            .setContentIntent(open()).setCategory(Notification.CATEGORY_REMINDER).setVisibility(Notification.VISIBILITY_PUBLIC).setOnlyAlertOnce(!alert).build());
    }
}
