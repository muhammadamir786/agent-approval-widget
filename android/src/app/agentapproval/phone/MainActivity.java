package app.agentapproval.phone;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.SpannableStringBuilder;
import android.text.Spanned;
import android.text.format.DateFormat;
import android.text.format.DateUtils;
import android.text.style.ForegroundColorSpan;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** Every screen of the app. */
public final class MainActivity extends Activity {
    private static final int CAMERA = 1, NOTIFY = 2;
    private State state;
    private LinearLayout page, top, bottom;
    private ScrollView scroll;
    private boolean scanning;
    private String picked, sending, screen = "";
    private long armedAt;
    private String drawn = "";
    private final Map<String, Boolean> opened = new HashMap<>();
    private final List<Runnable> clocks = new ArrayList<>();
    private final Handler tick = new Handler(Looper.getMainLooper());
    private final Runnable draw = this::draw;
    private final Runnable second = new Runnable() {
        @Override public void run() { for (Runnable r : clocks) r.run(); tick.postDelayed(this, 1000); }
    };

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        state = State.get(this);
        page = column();
        page.setPadding(dp(20), dp(16), dp(20), dp(16));
        top = column();
        bottom = column();
        scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.addView(top);
        page.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        page.addView(bottom);
        page.setOnApplyWindowInsetsListener((v, in) -> {
            int l, t, r, m;
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets i = in.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                l = i.left; t = i.top; r = i.right; m = i.bottom;
            } else { l = in.getSystemWindowInsetLeft(); t = in.getSystemWindowInsetTop(); r = in.getSystemWindowInsetRight(); m = in.getSystemWindowInsetBottom(); }
            v.setPadding(l + dp(20), t + dp(16), r + dp(20), m + dp(16));
            return in;
        });
        setContentView(page);
    }

    @Override protected void onStart() {
        super.onStart();
        state.visible = true;
        state.listeners.add(draw);
        if (state.computer != null) LinkService.start(this);
        drawn = "";
        draw();
        tick.post(second);
    }

    @Override protected void onStop() {
        super.onStop();
        state.visible = false;
        state.listeners.remove(draw);
        tick.removeCallbacks(second);
        if (scanning) { stopScan(); draw(); }
    }

    @SuppressLint("GestureBackNavigation")
    @Override public void onBackPressed() {
        if (scanning) { stopScan(); draw(); }
        else if (state.pairing) state.cancelPair();
        else if (picked != null && state.approvals().length() > 1) { picked = null; draw(); }
        else super.onBackPressed();
    }

    // ---- which screen to show

    private void draw() {
        JSONArray a = state.approvals();
        JSONObject one = null;
        for (int i = 0; i < a.length(); i++) if (a.optJSONObject(i).optString("id").equals(picked)) one = a.optJSONObject(i);
        // A lone request stays on screen even if more arrive while you read it.
        if (one == null && a.length() == 1) one = a.optJSONObject(0);
        picked = one == null ? null : one.optString("id");

        String now = scanning ? "scan" : state.pairing ? "pair" + state.pairCode : state.computer == null ? "start" : !state.connected ? "lost" : one != null ? one.optString("id") : a.length() > 0 ? "list" : "home";
        // Background changes must not redraw the buttons you are about to press.
        String all = now + sending + state.message + (one != null ? opened.get(one.optString("id")) + "/" + a.length() : now.equals("list") ? a.toString() : now.equals("home") ? withoutClock(state.view) : now.equals("lost") ? state.wifi + "" + state.lastSeen : "");
        if (all.equals(drawn)) return;
        drawn = all;
        if (!now.equals(screen)) { armedAt = System.currentTimeMillis() + 600; scroll.scrollTo(0, 0); }
        screen = now;
        clocks.clear();
        top.removeAllViews();
        bottom.removeAllViews();
        if (!state.message.isEmpty() && !scanning && !state.pairing) {
            LinearLayout box = box(top);
            box.addView(text(state.message, 15, R.color.text));
            box.addView(link("OK", v -> state.say("")));
        }
        if (scanning) scan();
        else if (state.pairing) pair();
        else if (state.computer == null) start();
        else if (!state.connected) lost();
        else if (one != null) approval(one, a.length());
        else if (a.length() > 0) list(a);
        else home();
    }

    private static String withoutClock(JSONObject v) {
        return v.optJSONObject("main") + "" + v.optJSONArray("notices") + v.optJSONArray("history");
    }

    private void start() {
        icon(top, "phone", R.color.blue, 32);
        top.addView(title("Connect to your computer"));
        gap(top, 8);
        top.addView(text("See what Kiro is doing and answer its approvals from here, while you are on the same Wi-Fi.", 16, R.color.soft));
        gap(top, 16);
        LinearLayout b = box(top);
        b.addView(text("On the computer", 16, R.color.text, true));
        b.addView(text("Open the widget's menu and choose Connect a phone. It shows a code to scan.", 15, R.color.soft));
        bottom.addView(button("Scan the code", true, v -> {
            state.message = "";
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) startScan();
            else requestPermissions(new String[] {Manifest.permission.CAMERA}, CAMERA);
        }));
    }

    private void startScan() { scanning = true; setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT); draw(); }
    private void stopScan() { scanning = false; setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED); }

    private void scan() {
        top.addView(title("Point at the code on your computer"));
        gap(top, 16);
        top.addView(new ScanView(this, s -> {
            Computer.Link link = Computer.read(s);
            if (link == null || !scanning) return; // some other QR code
            stopScan();
            state.pair(link);
        }, () -> { stopScan(); state.say("The camera could not be opened. Close other apps that use it, then try again."); }));
        bottom.addView(button("Cancel", false, v -> { stopScan(); draw(); }));
    }

    private void pair() {
        icon(top, "phone", R.color.blue, 32);
        if (state.pairCode == null) {
            top.addView(title("Connecting to " + state.pairName));
        } else {
            top.addView(title("Pair with this computer?"));
            gap(top, 16);
            LinearLayout b = box(top);
            b.addView(text("Computer", 14, R.color.soft));
            b.addView(text(state.pairName, 17, R.color.text, true));
            LinearLayout n = box(top);
            n.addView(text("Check that the widget shows", 14, R.color.soft));
            TextView code = text(state.pairCode.substring(0, 3) + " " + state.pairCode.substring(3), 32, R.color.text, true);
            code.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
            n.addView(code);
            top.addView(text("If it matches, press Yes on the computer.", 16, R.color.text));
            gap(top, 12);
            top.addView(text("This phone can then see Kiro's status and answer approvals. Nothing else.", 15, R.color.soft));
        }
        bottom.addView(button("Cancel", false, v -> state.cancelPair()));
    }

    private void lost() {
        String name = state.computer.name;
        icon(top, "plug", R.color.red, 32);
        top.addView(title(state.lastSeen == 0 ? "Connecting to " + name : "Can't reach " + name));
        if (state.lastSeen > 0) { gap(top, 4); top.addView(text("Last seen " + DateUtils.formatSameDayTime(state.lastSeen, System.currentTimeMillis(), java.text.DateFormat.MEDIUM, java.text.DateFormat.SHORT), 15, R.color.soft)); }
        gap(top, 16);
        LinearLayout b = box(top);
        b.addView(text("Check that", 16, R.color.text, true));
        if (!state.wifi) b.addView(text("This phone is on Wi-Fi. It isn't at the moment.", 15, R.color.red));
        else b.addView(text("This phone and the computer are on the same Wi-Fi", 15, R.color.soft));
        gap(b, 6);
        b.addView(text("The computer is on and awake", 15, R.color.soft));
        gap(b, 6);
        b.addView(text("The widget is open", 15, R.color.soft));
        top.addView(text("Nothing is approved while you are disconnected. Requests wait on the computer.", 15, R.color.soft));
        bottom.addView(button("Try again", true, v -> { LinkService.start(this); Toast.makeText(this, "Trying again", Toast.LENGTH_SHORT).show(); }));
        bottom.addView(link("Forget this computer", v -> askForget()));
    }

    private void home() {
        JSONObject v = state.view, m = v.optJSONObject("main");
        if (m == null) m = new JSONObject();
        LinearLayout head = row(top);
        TextView t = title("Kiro");
        head.addView(t, new LinearLayout.LayoutParams(0, -2, 1));
        head.addView(text("● ", 12, R.color.green));
        head.addView(text(state.computer.name, 14, R.color.soft));
        gap(top, 16);

        String kind = m.optString("kind");
        long since = m.optLong("since"), until = m.optLong("until"), last = m.optLong("last");
        LinearLayout now = box(top);
        int more = m.optInt("more");
        if (kind.equals("working")) status(now, m.optString("icon"), R.color.blue, m.optString("text"), m.optString("label") + (more > 0 ? " (+" + more + " more)" : ""), () -> ago(state.now() - since));
        else if (kind.equals("done") && m.optBoolean("failed")) status(now, "hand", R.color.red, "Kiro stopped with an error", m.optString("label"), () -> ago(until - since));
        else if (kind.equals("done")) status(now, "check", R.color.green, "Kiro finished its turn", m.optString("label"), () -> ago(until - since));
        else status(now, "moon", R.color.soft, "Kiro is idle", m.optString("label"), last == 0 ? null : () -> ago(state.now() - last) + " ago");

        JSONArray notices = v.optJSONArray("notices");
        for (int i = 0; notices != null && i < notices.length(); i++) {
            JSONObject n = notices.optJSONObject(i);
            boolean ask = n.optString("kind").equals("kiro");
            status(box(top), ask ? "out" : "shield", ask ? R.color.amber : R.color.red, n.optString("title"), n.optString("text"), null);
        }
        alerts();

        JSONArray h = v.optJSONArray("history");
        boolean any = false;
        for (int i = 0; h != null && i < h.length(); i++) {
            JSONObject x = h.optJSONObject(i);
            if (!DateUtils.isToday(x.optLong("at") - state.skew)) continue;
            if (!any) { gap(top, 8); top.addView(text("Answered today", 14, R.color.soft)); any = true; }
            boolean ok = x.optString("decision").equals("allow");
            LinearLayout r = row(top);
            r.setPadding(0, dp(12), 0, dp(12));
            icon(r, ok ? "check" : "cross", ok ? R.color.green : R.color.red, 22);
            LinearLayout mid = column();
            mid.addView(exact(x.optString("what"), 16, false));
            String by = x.optString("by");
            mid.addView(text((ok ? "Approved" : "Denied") + (by.equals("computer") ? " on computer, " : " on " + by + ", ") + DateFormat.getTimeFormat(this).format(new Date(x.optLong("at") - state.skew)), 14, R.color.soft));
            r.addView(mid, new LinearLayout.LayoutParams(0, -2, 1));
        }
        bottom.addView(link("Forget this computer", x -> askForget()));
    }

    /** Asks for what alerts need, one thing at a time. */
    private void alerts() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            LinearLayout b = box(top);
            b.addView(text("Get alerts when Kiro needs you", 16, R.color.text, true));
            b.addView(text("They show only the project name. The command stays hidden until you open it.", 15, R.color.soft));
            b.addView(link("Turn on alerts", v -> requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, NOTIFY)));
        } else if (!getSystemService(PowerManager.class).isIgnoringBatteryOptimizations(getPackageName())) {
            LinearLayout b = box(top);
            b.addView(text("Keep alerts on while the phone sleeps", 16, R.color.text, true));
            b.addView(text("Android pauses apps to save battery, so alerts could arrive late. This lets the app stay connected, and uses a little more battery.", 15, R.color.soft));
            b.addView(link("Allow", v -> batterySettings()));
        }
    }

    @SuppressLint("BatteryLife")
    private void batterySettings() {
        try { startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName()))); }
        catch (RuntimeException e) { startActivity(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)); }
    }

    private void list(JSONArray a) {
        top.addView(title(a.length() + " waiting for you"));
        gap(top, 4);
        top.addView(text("Oldest first. Tap one to answer it.", 15, R.color.soft));
        gap(top, 12);
        for (int i = 0; i < a.length(); i++) {
            JSONObject x = a.optJSONObject(i);
            LinearLayout r = row(top);
            r.setPadding(0, dp(14), 0, dp(14));
            r.setBackground(new RippleDrawable(ColorStateList.valueOf(color(R.color.line)), null, new GradientDrawable()));
            icon(r, x.optString("icon"), R.color.text, 22);
            LinearLayout mid = column();
            mid.addView(exact(x.optBoolean("tooLong") ? x.optString("heading") : x.optString("subject").split("\n")[0], 16, false));
            mid.addView(text(x.optString("project"), 14, R.color.soft));
            r.addView(mid, new LinearLayout.LayoutParams(0, -2, 1));
            icon(r, "right", R.color.soft, 20);
            r.setOnClickListener(v -> { if (ready()) { picked = x.optString("id"); draw(); } });
        }
    }

    private void approval(JSONObject a, int waiting) {
        String id = a.optString("id");
        if (waiting > 1) top.addView(link("Back to all " + waiting, v -> { picked = null; draw(); }));
        LinearLayout head = row(top);
        icon(head, "hand", R.color.amber, 26);
        LinearLayout mid = column();
        mid.addView(text(a.optString("heading"), 19, R.color.text, true));
        mid.addView(text(a.optString("label"), 14, R.color.soft));
        head.addView(mid, new LinearLayout.LayoutParams(0, -2, 1));
        if (!a.optString("description").isEmpty()) { gap(top, 14); top.addView(exact(a.optString("description"), 16, false)); }
        gap(top, 14);
        long expires = a.optLong("expiresAt");
        if (a.optBoolean("tooLong")) {
            box(top).addView(text("This request is too long to show in full here. Please answer it on the computer.", 16, R.color.text));
            return;
        }
        box(top).addView(exact(a.optString("subject"), 16, true));
        boolean open = opened.containsKey(id) ? opened.get(id) : a.optBoolean("openDetails");
        top.addView(link(open ? "Hide details" : "Show details", v -> { opened.put(id, !open); draw(); }));
        JSONArray d = a.optJSONArray("details");
        for (int i = 0; open && d != null && i < d.length(); i++) {
            JSONArray kv = d.optJSONArray(i);
            top.addView(exact(kv.optString(0), 14, false));
            box(top).addView(exact(kv.optString(1), 14, true));
        }
        gap(bottom, 10);
        TextView left = text("", 14, R.color.soft);
        clock(left, () -> sending != null ? "Sending your answer" : "Moves to Kiro if not answered in " + Math.max(1, (expires - state.now() + 59999) / 60000) + " min");
        bottom.addView(left);
        gap(bottom, 10);
        LinearLayout two = row(bottom);
        Button no = button("Deny", false, v -> answer(id, false)), yes = button("Approve", true, v -> answer(id, true));
        for (Button b : new Button[] {no, yes}) { b.setFilterTouchesWhenObscured(true); b.setEnabled(sending == null); b.setAlpha(sending == null ? 1 : 0.5f); }
        two.addView(no, new LinearLayout.LayoutParams(0, -2, 1));
        View space = new View(this);
        two.addView(space, new LinearLayout.LayoutParams(dp(12), 1));
        two.addView(yes, new LinearLayout.LayoutParams(0, -2, 1));
    }

    /** Ignores a tap that was already on its way when the screen changed. */
    private boolean ready() { return System.currentTimeMillis() >= armedAt; }

    private void answer(String id, boolean allow) {
        if (!ready() || sending != null) return;
        sending = id;
        state.message = "";
        draw();
        state.answer(id, allow, problem -> {
            sending = null;
            if (problem != null) state.say(problem);
            else { Toast.makeText(this, allow ? "Approved" : "Denied", Toast.LENGTH_SHORT).show(); draw(); }
        });
    }

    private void askForget() {
        new AlertDialog.Builder(this).setTitle("Forget this computer?").setMessage("You will stop getting approvals here until you scan a new code.")
            .setNegativeButton("Cancel", null).setPositiveButton("Forget", (d, w) -> state.forget("")).show();
    }

    @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) {
        boolean ok = r.length > 0 && r[0] == PackageManager.PERMISSION_GRANTED;
        if (code == CAMERA && ok) startScan();
        else if (code == CAMERA) state.say("The camera is needed to scan the code. You can allow it in Android's settings for this app.");
        else if (code == NOTIFY && !ok && Build.VERSION.SDK_INT >= 33 && !shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
            // Android no longer shows its question, so the setting is the only way.
            startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
        }
        drawn = "";
        draw();
    }

    // ---- small building blocks

    private interface Text { String get(); }
    private int dp(float v) { return Math.round(v * getResources().getDisplayMetrics().density); }
    private int color(int id) { return getColor(id); }
    private LinearLayout column() { LinearLayout l = new LinearLayout(this); l.setOrientation(LinearLayout.VERTICAL); return l; }
    private LinearLayout row(ViewGroup in) { LinearLayout l = new LinearLayout(this); l.setGravity(Gravity.CENTER_VERTICAL); in.addView(l, new LinearLayout.LayoutParams(-1, -2)); return l; }
    private void gap(ViewGroup in, int size) { in.addView(new View(this), new LinearLayout.LayoutParams(1, dp(size))); }
    private void clock(TextView t, Text f) { Runnable r = () -> { String s = f.get(); if (!s.contentEquals(t.getText())) t.setText(s); }; r.run(); clocks.add(r); }

    private LinearLayout box(ViewGroup in) {
        LinearLayout l = column();
        GradientDrawable g = new GradientDrawable();
        g.setColor(color(R.color.box));
        g.setCornerRadius(dp(14));
        l.setBackground(g);
        l.setPadding(dp(16), dp(14), dp(16), dp(14));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(-1, -2);
        p.bottomMargin = dp(12);
        in.addView(l, p);
        return l;
    }

    private void status(LinearLayout in, String ic, int col, String title, String sub, Text right) {
        LinearLayout r = row(in);
        icon(r, ic, col, 24);
        LinearLayout mid = column();
        mid.addView(exact(title, 17, false));
        if (!sub.isEmpty()) mid.addView(text(sub, 14, R.color.soft));
        r.addView(mid, new LinearLayout.LayoutParams(0, -2, 1));
        if (right != null) { TextView t = text("", 14, R.color.soft); t.setPadding(dp(8), 0, 0, 0); clock(t, right); r.addView(t); }
    }

    private void icon(LinearLayout in, String name, int col, int size) {
        ImageView v = new ImageView(this);
        int id = getResources().getIdentifier("ic_" + name, "drawable", getPackageName());
        v.setImageResource(id == 0 ? R.drawable.ic_dots : id);
        v.setImageTintList(ColorStateList.valueOf(color(col)));
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(dp(size), dp(size));
        if (in.getOrientation() == LinearLayout.VERTICAL) p.bottomMargin = dp(12); else p.rightMargin = dp(14);
        in.addView(v, p);
    }

    private TextView text(String s, int size, int col) { return text(s, size, col, false); }
    private TextView text(String s, int size, int col, boolean strong) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(size);
        t.setTextColor(color(col));
        t.setLineSpacing(0, 1.15f);
        if (strong) t.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return t;
    }
    private TextView title(String s) { TextView t = text(s, 24, R.color.text, true); if (Build.VERSION.SDK_INT >= 28) t.setAccessibilityHeading(true); return t; }

    /** Shows characters that are invisible or reorder text, since they could disguise a command. */
    private TextView exact(String s, int size, boolean code) {
        SpannableStringBuilder b = new SpannableStringBuilder();
        s = s.replace("\r\n", "\n");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            boolean odd = (c < 32 && c != '\n' && c != '\t') || (c >= 0x7f && c <= 0x9f) || c == 0xad || c == 0x61c || (c >= 0x200b && c <= 0x200f) || (c >= 0x2028 && c <= 0x202e) || (c >= 0x2060 && c <= 0x206f) || c == 0xfeff;
            if (!odd) { b.append(c); continue; }
            int at = b.length();
            b.append(String.format("\\u%04x", (int) c));
            b.setSpan(new ForegroundColorSpan(color(R.color.red)), at, b.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        }
        TextView t = text("", size, R.color.text);
        t.setText(b);
        if (code) { t.setTypeface(Typeface.MONOSPACE); t.setTextIsSelectable(true); }
        return t;
    }

    private Button button(String s, boolean main, View.OnClickListener on) {
        Button b = new Button(this);
        b.setText(s);
        b.setAllCaps(false);
        b.setTextSize(17);
        b.setTextColor(color(main ? R.color.on_blue : R.color.text));
        b.setMinHeight(dp(54));
        b.setStateListAnimator(null);
        GradientDrawable g = new GradientDrawable();
        g.setCornerRadius(dp(14));
        g.setColor(color(main ? R.color.blue : R.color.page));
        if (!main) g.setStroke(dp(1), color(R.color.soft));
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(color(R.color.line)), g, null));
        b.setLayoutParams(new LinearLayout.LayoutParams(-1, -2));
        b.setOnClickListener(on);
        return b;
    }

    private TextView link(String s, View.OnClickListener on) {
        TextView t = text(s, 15, R.color.blue, true);
        t.setMinHeight(dp(48));
        t.setGravity(Gravity.CENTER_VERTICAL);
        t.setOnClickListener(on);
        t.setLayoutParams(new LinearLayout.LayoutParams(-2, -2));
        return t;
    }

    private static String ago(long ms) {
        long m = ms / 60000;
        return m < 1 ? Math.max(0, ms / 1000) + " sec" : m < 60 ? m + " min" : m / 60 + " h " + m % 60 + " min";
    }
}
