package app.agentapproval.phone;

import java.net.URLDecoder;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/** The computer this phone is paired with. No Android code, so it can be tested on a PC. */
final class Computer {
    final String name, pin, token;
    final List<String> hosts;
    final int port;

    Computer(String name, String pin, String token, List<String> hosts, int port) {
        this.name = name; this.pin = pin; this.token = token; this.hosts = hosts; this.port = port;
    }

    Computer with(String newName, String newToken) { return new Computer(newName, pin, newToken, hosts, port); }

    /** The same computer at a new address, which is tried first from now on. */
    Computer at(String host, int newPort) {
        List<String> all = new ArrayList<>();
        all.add(host);
        for (String h : hosts) if (!h.equals(host) && all.size() < 4) all.add(h);
        return new Computer(name, pin, token, all, newPort);
    }

    static final class Link {
        final Computer computer;
        final String secret;
        Link(Computer c, String s) { computer = c; secret = s; }
    }

    /** Reads the QR code. Returns null for anything that is not one of ours. */
    static Link read(String text) {
        String start = "agentapproval:pair?";
        if (text == null || !text.startsWith(start) || text.length() > 1000) return null;
        try {
            Map<String, String> q = new HashMap<>();
            for (String part : text.substring(start.length()).split("&")) {
                int i = part.indexOf('=');
                if (i > 0) q.put(part.substring(0, i), URLDecoder.decode(part.substring(i + 1), "UTF-8"));
            }
            String pin = q.get("f"), secret = q.get("s"), hosts = q.get("h"), name = q.get("n");
            int port = Integer.parseInt(q.get("p"));
            if (!"1".equals(q.get("v")) || !pin.matches("[\\w-]{43}") || !secret.matches("[\\w-]{43}") || port < 1 || port > 65535) return null;
            List<String> list = new ArrayList<>();
            for (String h : hosts.split(",")) if (h.matches("\\d{1,3}(\\.\\d{1,3}){3}")) list.add(h);
            if (list.isEmpty()) return null;
            return new Link(new Computer(name == null || name.isEmpty() ? "your computer" : name, pin, "", list, port), secret);
        } catch (Exception e) {
            return null;
        }
    }

    static List<String> list(String commas) { return new ArrayList<>(Arrays.asList(commas.split(","))); }
}
