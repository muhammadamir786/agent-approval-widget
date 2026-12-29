package app.agentapproval.phone;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Base64;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.Set;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/** Talks to the widget. No Android code, so it can be tested on a PC. */
final class Client {
    interface Opener { URLConnection open(URL url) throws IOException; }
    interface Binder { void bind(DatagramSocket socket) throws IOException; }
    interface Lines { void line(String text) throws IOException; }

    /** The computer answered, but said no. */
    static final class Refused extends IOException {
        final int code;
        Refused(int code) { super("Refused: " + code); this.code = code; }
    }

    static final int CONNECT_MS = 4000;
    private final Opener opener;
    volatile HttpsURLConnection live;

    Client(Opener opener) { this.opener = opener; }

    private HttpsURLConnection send(Computer c, String host, String method, String path, String body, int readMs) throws IOException {
        HttpsURLConnection u = (HttpsURLConnection) opener.open(new URL("https", host, c.port, path));
        try {
            SSLContext tls = SSLContext.getInstance("TLS");
            tls.init(null, new TrustManager[] {new OnlyThis(c.pin)}, new SecureRandom());
            u.setSSLSocketFactory(tls.getSocketFactory());
        } catch (java.security.GeneralSecurityException e) {
            throw new IOException(e);
        }
        // The address can be anything: the exact certificate is what identifies the computer.
        u.setHostnameVerifier((h, s) -> true);
        u.setInstanceFollowRedirects(false);
        u.setUseCaches(false);
        u.setConnectTimeout(CONNECT_MS);
        u.setReadTimeout(readMs);
        u.setRequestMethod(method);
        u.setRequestProperty("Connection", "close");
        if (!c.token.isEmpty()) u.setRequestProperty("Authorization", "Bearer " + c.token);
        if (body != null) {
            byte[] b = body.getBytes(StandardCharsets.UTF_8);
            u.setDoOutput(true);
            u.setFixedLengthStreamingMode(b.length); // also stops silent resending
            u.setRequestProperty("Content-Type", "application/json");
            try (OutputStream out = u.getOutputStream()) { out.write(b); }
        }
        return u;
    }

    /** Reads lines until the computer closes the connection. */
    void lines(Computer c, String host, String method, String path, String body, int readMs, Lines each) throws IOException {
        HttpsURLConnection u = send(c, host, method, path, body, readMs);
        live = u;
        try {
            int code = u.getResponseCode();
            if (code != 200) throw new Refused(code);
            BufferedReader in = new BufferedReader(new InputStreamReader(u.getInputStream(), StandardCharsets.UTF_8));
            for (String s; (s = in.readLine()) != null; ) if (!s.isEmpty()) each.line(s);
        } finally {
            live = null;
            u.disconnect();
        }
    }

    /** Returns the status code. */
    int post(Computer c, String host, String path, String body) throws IOException {
        HttpsURLConnection u = send(c, host, "POST", path, body, 8000);
        try { return u.getResponseCode(); } finally { u.disconnect(); }
    }

    void hangUp() {
        HttpsURLConnection u = live;
        if (u != null) u.disconnect();
    }

    /** Asks the local network where the computer is now. Returns {address, port} or null. */
    static String[] find(Computer c, int port, Binder binder) {
        try (DatagramSocket s = new DatagramSocket()) {
            if (binder != null) binder.bind(s);
            s.setBroadcast(true);
            s.setSoTimeout(1500);
            byte[] ask = ("agent-approval-widget? " + c.pin.substring(0, 16)).getBytes(StandardCharsets.UTF_8);
            Set<InetAddress> to = new LinkedHashSet<>();
            to.add(InetAddress.getByName("255.255.255.255"));
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (n.isUp() && !n.isLoopback()) for (InterfaceAddress a : n.getInterfaceAddresses()) if (a.getBroadcast() != null) to.add(a.getBroadcast());
            }
            for (InetAddress a : to) try { s.send(new DatagramPacket(ask, ask.length, a, port)); } catch (IOException ignored) { }
            DatagramPacket in = new DatagramPacket(new byte[200], 200);
            for (int i = 0; i < 5; i++) {
                s.receive(in);
                String[] t = new String(in.getData(), 0, in.getLength(), StandardCharsets.UTF_8).split(" ");
                if (t.length == 2 && t[0].equals("agent-approval-widget!") && t[1].matches("\\d{1,5}")) return new String[] {in.getAddress().getHostAddress(), t[1]};
            }
        } catch (SocketTimeoutException e) {
            return null;
        } catch (IOException | RuntimeException e) {
            return null;
        }
        return null;
    }

    /** Accepts one certificate only: the one whose fingerprint was in the QR code. */
    private static final class OnlyThis implements X509TrustManager {
        private final byte[] pin;
        OnlyThis(String pin) { this.pin = Base64.getUrlDecoder().decode(pin); }
        @Override public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {
            try {
                if (chain.length > 0 && MessageDigest.isEqual(pin, MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded()))) return;
            } catch (java.security.NoSuchAlgorithmException e) {
                throw new CertificateException(e);
            }
            throw new CertificateException("This is not the computer you paired with");
        }
        @Override public void checkClientTrusted(X509Certificate[] chain, String type) throws CertificateException { throw new CertificateException(); }
        @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
    }
}
