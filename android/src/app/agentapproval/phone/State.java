package app.agentapproval.phone;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import java.io.IOException;
import java.net.Proxy;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What the app knows. Changed on the main thread only. */
final class State {
    private static State one;
    static synchronized State get(Context c) { return one != null ? one : (one = new State(c.getApplicationContext())); }

    final Context app;
    final Handler main = new Handler(Looper.getMainLooper());
    private final SharedPreferences prefs;
    volatile Computer computer;
    volatile String host;      // the address that worked last
    boolean connected, wifi = true, visible;
    long lastSeen, skew;
    JSONObject view;
    String pairName, pairCode; // set while the computer is asked to confirm
    boolean pairing;
    String message = "";       // shown once at the top of the screen
    private Client pairClient;
    final List<Runnable> listeners = new ArrayList<>();

    private State(Context c) {
        app = c;
        prefs = c.getSharedPreferences("app", Context.MODE_PRIVATE);
        lastSeen = prefs.getLong("lastSeen", 0);
        if (prefs.contains("token")) computer = new Computer(prefs.getString("name", ""), prefs.getString("pin", ""), prefs.getString("token", ""), Computer.list(prefs.getString("hosts", "")), prefs.getInt("port", 0));
    }

    void changed() { for (Runnable r : new ArrayList<>(listeners)) r.run(); }
    void say(String text) { message = text; changed(); }

    void save(Computer c) {
        computer = c;
        prefs.edit().putString("name", c.name).putString("pin", c.pin).putString("token", c.token).putString("hosts", String.join(",", c.hosts)).putInt("port", c.port).apply();
    }

    void forget(String why) {
        computer = null; host = null; view = null; connected = false; lastSeen = 0;
        prefs.edit().clear().apply();
        app.stopService(new Intent(app, LinkService.class));
        say(why);
    }

    void setConnected(boolean on) {
        if (connected || on) { lastSeen = System.currentTimeMillis(); prefs.edit().putLong("lastSeen", lastSeen).apply(); }
        connected = on;
        if (!on) view = null; // never show, or answer, something that may be out of date
        changed();
    }

    long now() { return System.currentTimeMillis() + skew; }
    JSONArray approvals() { JSONArray a = view == null ? null : view.optJSONArray("approvals"); return a == null ? new JSONArray() : a; }

    /** Uses Wi-Fi (or a cable), so nothing ever goes out over mobile data. */
    static Network homeNetwork(Context c) {
        ConnectivityManager cm = c.getSystemService(ConnectivityManager.class);
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities k = cm.getNetworkCapabilities(n);
            if (k != null && !k.hasTransport(NetworkCapabilities.TRANSPORT_VPN) && (k.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || k.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) return n;
        }
        return null;
    }

    Client client() {
        return new Client(url -> {
            Network n = homeNetwork(app);
            if (n == null) throw new IOException("Not on Wi-Fi");
            return n.openConnection(url, Proxy.NO_PROXY);
        });
    }

    void pair(Computer.Link link) {
        if (pairing) return;
        pairing = true; pairCode = null; pairName = link.computer.name; message = "";
        Client c = pairClient = client();
        changed();
        new Thread(() -> {
            String problem = homeNetwork(app) == null ? "This phone is not on Wi-Fi. Connect it to the same Wi-Fi as the computer, then scan again."
                : "Could not reach the computer. Check that both are on the same Wi-Fi, and that Windows allows the widget on this network. Then scan a new code.";
            Computer[] done = new Computer[1];
            boolean[] answered = new boolean[1];
            for (String h : link.computer.hosts) {
                try {
                    String body = new JSONObject().put("secret", link.secret).put("name", phoneName()).toString();
                    c.lines(link.computer, h, "POST", "/pair", body, 150000, line -> {
                        try {
                            JSONObject o = new JSONObject(line);
                            if (o.has("code")) { answered[0] = true; main.post(() -> { if (pairClient == c) { pairCode = o.optString("code"); pairName = o.optString("name", pairName); changed(); } }); }
                            if (o.has("token")) done[0] = link.computer.with(o.optString("name", link.computer.name), o.getString("token")).at(h, link.computer.port);
                        } catch (JSONException e) { throw new IOException(e); }
                    });
                } catch (Client.Refused e) {
                    problem = "That code no longer works. Choose Connect a phone in the widget to get a new one.";
                    break;
                } catch (IOException | JSONException e) { /* try the next address */ }
                if (answered[0]) { problem = "The computer did not let this phone in."; break; }
            }
            String text = problem;
            main.post(() -> {
                if (pairClient != c) return; // cancelled here
                pairing = false; pairCode = null; pairClient = null;
                if (done[0] == null) { say(text); return; }
                save(done[0]);
                LinkService.start(app);
                changed();
            });
        }, "pair").start();
    }

    void cancelPair() {
        Client c = pairClient;
        pairClient = null; pairing = false; pairCode = null;
        if (c != null) new Thread(c::hangUp).start();
        changed();
    }

    interface Answered { void result(String problem); }

    void answer(String id, boolean allow, Answered then) {
        Computer c = computer;
        String h = host;
        if (c == null || h == null || !connected) { then.result("Not connected, so nothing was sent."); return; }
        new Thread(() -> {
            String problem = null;
            try {
                int code = client().post(c, h, "/answer", new JSONObject().put("id", id).put("decision", allow ? "allow" : "deny").toString());
                if (code == 409) problem = "This was already answered, or has moved to Kiro.";
                else if (code == 401) problem = "This phone is no longer paired.";
                else if (code != 200) problem = "The computer did not accept the answer.";
            } catch (IOException | JSONException e) {
                problem = "The connection dropped. Check on the computer whether your answer arrived.";
            }
            String text = problem;
            main.post(() -> then.result(text));
        }, "answer").start();
    }

    static String phoneName() {
        String m = Build.MODEL, b = Build.MANUFACTURER;
        return m.toLowerCase().startsWith(b.toLowerCase()) ? m : b.substring(0, 1).toUpperCase() + b.substring(1) + " " + m;
    }
}
