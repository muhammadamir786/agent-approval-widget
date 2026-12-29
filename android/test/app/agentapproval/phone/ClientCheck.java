package app.agentapproval.phone;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.RGBLuminanceSource;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.net.Proxy;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Runs the app's own connection code on a PC. Driven by android/test/run.js. */
public final class ClientCheck {
    static String field(String json, String name) { Matcher m = Pattern.compile("\"" + name + "\":\"([^\"]*)\"").matcher(json); return m.find() ? m.group(1) : ""; }
    static void out(String s) { System.out.println(s); System.out.flush(); }

    public static void main(String[] a) throws Exception {
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        int size = Integer.parseInt(in.readLine()), scale = 4, side = (size + 8) * scale;
        int[] px = new int[side * side];
        java.util.Arrays.fill(px, 0xffffff);
        for (int y = 0; y < size; y++) {
            String row = in.readLine();
            for (int i = 0; i < size * scale * scale; i++) if (row.charAt(i % (size * scale) / scale) == '1') px[((y + 4) * scale + i / (size * scale)) * side + 4 * scale + i % (size * scale)] = 0;
        }
        String text = new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(side, side, px)))).getText();
        Computer.Link link = Computer.read(text);
        out("name " + link.computer.name);
        out("strange " + (Computer.read("https://example.com") == null && Computer.read("agentapproval:pair?v=1") == null && Computer.read(null) == null));
        Client c = new Client(u -> u.openConnection(Proxy.NO_PROXY));
        String host = "127.0.0.1";

        char[] p = link.computer.pin.toCharArray();
        p[5] = p[5] == 'A' ? 'B' : 'A';
        try { c.post(new Computer("x", new String(p), "", link.computer.hosts, link.computer.port), host, "/pair", "{}"); out("impostor accepted"); }
        catch (IOException e) { out("impostor refused"); }

        String[] token = {""};
        c.lines(link.computer, host, "POST", "/pair", "{\"secret\":\"" + link.secret + "\",\"name\":\"Pixel 9\"}", 20000, s -> {
            if (s.contains("\"code\"")) out("code " + field(s, "code"));
            if (s.contains("\"token\"")) token[0] = field(s, "token");
        });
        Computer me = link.computer.with(link.computer.name, token[0]);
        try { c.lines(link.computer.with("x", "wrong-token-wrong-token"), host, "GET", "/stream", null, 5000, s -> { }); }
        catch (Client.Refused e) { out("stranger " + e.code); }
        Thread t = new Thread(() -> {
            try { c.lines(me, host, "GET", "/stream", null, 20000, s -> { out("approval " + (s.contains("\"approvals\":[]") ? "none" : field(s, "id") + " " + field(s, "subject"))); }); out("ended"); }
            catch (IOException e) { out("ended"); }
        });
        t.start();
        for (String s; (s = in.readLine()) != null; ) {
            String[] w = s.split(" ");
            if (w[0].equals("answer")) out("answered " + c.post(me, host, "/answer", "{\"id\":\"" + w[1] + "\",\"decision\":\"" + w[2] + "\"}"));
            if (w[0].equals("find")) { String[] f = Client.find(me, me.port, null); out("found " + (f == null ? "nothing" : f[1])); }
            if (w[0].equals("quit")) break;
        }
        t.join(5000);
        System.exit(0);
    }
}
