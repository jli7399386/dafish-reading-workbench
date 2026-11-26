package com.dafish.study;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.MessageDigest;
import java.util.Random;
import java.util.UUID;

import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;

/**
 * Edge 免费语音（微软 readaloud 接口）的最小实现：
 * 自己握手、自己收发 WebSocket 帧，不依赖任何第三方库。
 *
 * 协议要点：
 *  1) URL 需要 Sec-MS-GEC 签名（SHA256(ticks+token)，ticks 按 5 分钟取整）
 *  2) 先发一条 speech.config 文本帧，再发 SSML 文本帧
 *  3) 服务端返回二进制音频帧（前 2 字节是本帧头长度），收完 Path:turn.end 即结束
 */
public class EdgeTts {

    private static volatile String lastMeta = "";
    public static String getLastMeta() { return lastMeta; }

    private static final String HOST = "speech.platform.bing.com";
    private static final String PATH = "/consumer/speech/synthesize/readaloud/edge/v1";
    private static final String TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
    private static final String UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
            + "(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
    private static final String ORIGIN = "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold";

    /* 串行合成：微软对并发很敏感，插件默认也是 1 */
    private static final java.util.concurrent.Semaphore EDGE_SLOTS = new java.util.concurrent.Semaphore(1);

    public static byte[] synth(String text, String voice, float rate, String secGec) throws Exception {
        EDGE_SLOTS.acquire();
        try {
            return synthOnce(text, voice, rate, secGec);
        } finally {
            EDGE_SLOTS.release();
        }
    }

    private static byte[] synthOnce(String text, String voice, float rate, String secGec) throws Exception {
        if (text == null || text.trim().isEmpty()) throw new IOException("空文本");
        String v = (voice == null || voice.isEmpty()) ? "zh-CN-XiaoxiaoNeural" : voice;
        String url = PATH + "?TrustedClientToken=" + TOKEN
                + "&Sec-MS-GEC=" + (secGec == null ? "" : secGec)
                + "&Sec-MS-GEC-Version=2-143.0.3650.96"
                + "&ConnectionId=" + UUID.randomUUID().toString().replace("-", "");

        SSLSocket sock = (SSLSocket) ((SSLSocketFactory) SSLSocketFactory.getDefault()).createSocket(HOST, 443);
        sock.setSoTimeout(25000);
        try {
            sock.startHandshake();
            InputStream in = sock.getInputStream();
            OutputStream out = sock.getOutputStream();

            String key = base64(new byte[]{0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x18,
                    0x29, 0x3a, 0x4b, 0x5c, 0x6d, 0x7e, 0x0f, 0x10});
            String req = "GET " + url + " HTTP/1.1\r\n"
                    + "Host: " + HOST + "\r\n"
                    + "Connection: Upgrade\r\n"
                    + "Upgrade: websocket\r\n"
                    + "Sec-WebSocket-Key: " + key + "\r\n"
                    + "Sec-WebSocket-Version: 13\r\n"
                    + "Origin: " + ORIGIN + "\r\n"
                    + "User-Agent: " + UA + "\r\n"
                    + "Accept: */*\r\n"
                    + "Accept-Language: en-US,en;q=0.9\r\n"
                    + "Accept-Encoding: gzip, deflate, br\r\n"
                    + "Sec-Fetch-Site: none\r\n"
                    + "Sec-Fetch-Mode: websocket\r\n"
                    + "Sec-Fetch-Dest: empty\r\n"
                    + "Pragma: no-cache\r\n"
                    + "Cache-Control: no-cache\r\n\r\n";
            out.write(req.getBytes("UTF-8"));
            out.flush();

            String statusLine = readLine(in);
            StringBuilder hdrs = new StringBuilder();
            String line;
            int contentLen = -1;
            if (statusLine != null) {
                while ((line = readLine(in)) != null && line.length() > 0) {
                    hdrs.append(line).append('|');
                    String low = line.toLowerCase();
                    if (low.startsWith("content-length:")) {
                        try { contentLen = Integer.parseInt(line.substring(15).trim()); } catch (Exception ignored) {}
                    }
                }
            }
            if (statusLine == null || !statusLine.contains("101")) {
                String body = "";
                try {
                    int max = (contentLen > 0 && contentLen < 600) ? contentLen : 400;
                    ByteArrayOutputStream bo = new ByteArrayOutputStream();
                    for (int i = 0; i < max; i++) {
                        int c = in.read();
                        if (c < 0) break;
                        bo.write(c);
                    }
                    body = new String(bo.toByteArray(), "UTF-8").replaceAll("\\s+", " ").trim();
                } catch (Exception ignored) {}
                if (body.length() > 260) body = body.substring(0, 260);
                throw new IOException("握手失败：" + statusLine + (body.isEmpty() ? "" : " | " + body));
            }

            String ridHex = UUID.randomUUID().toString().replace("-", "");
            String cfg = "X-RequestId:" + ridHex + "\r\n"
                    + "Content-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n"
                    + "{\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":{"
                    + "\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"true\"},"
                    + "\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}";
            sendText(out, cfg);

            String ssml = "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'>"
                    + "<voice name='" + v + "'><prosody rate='" + rateStr(rate) + "' pitch='+0Hz'>"
                    + escapeXml(text)
                    + "</prosody></voice></speak>";
            sendText(out, "X-RequestId:" + UUID.randomUUID().toString().replace("-", "") + "\r\n"
                    + "Content-Type:application/ssml+xml\r\n"
                    + "X-Microsoft-OutputFormat:audio-24khz-48kbitrate-mono-mp3\r\n"
                    + "Path:ssml\r\n\r\n" + ssml);

            ByteArrayOutputStream audio = new ByteArrayOutputStream();
            StringBuilder meta = new StringBuilder();
            int[] op = new int[1];
            boolean done = false;
            for (int guard = 0; guard < 400 && !done; guard++) {
                byte[] frame = readFrame(in, op);
                if (frame == null) break;
                if (op[0] == 0x8) break;                 // close
                if (op[0] == 0x1) {                      // 文本帧：路径信息 / 元数据
                    String s = new String(frame, "UTF-8");
                    if (s.contains("turn.end")) done = true;
                    if (s.contains("audio.metadata")) {
                        int cut = s.indexOf("\r\n\r\n");
                        if (cut > 0) meta.append(s.substring(cut + 4));
                    }
                } else if (op[0] == 0x2) {               // 二进制：音频
                    if (frame.length < 2) continue;
                    int hlen = ((frame[0] & 0xFF) << 8) | (frame[1] & 0xFF);
                    int start = 2 + hlen;
                    if (start < frame.length) {
                        audio.write(frame, start, frame.length - start);
                    }
                }
            }
            lastMeta = meta.toString();
            byte[] data = audio.toByteArray();
            if (data.length == 0) throw new IOException("没有收到音频");
            return data;
        } finally {
            try { sock.close(); } catch (Exception ignored) {}
        }
    }

    private static String rateStr(float rate) {
        int pct = Math.round((rate - 1f) * 100f);
        if (pct > 100) pct = 100;
        if (pct < -60) pct = -60;
        return (pct >= 0 ? "+" : "") + pct + "%";
    }

    private static String escapeXml(String s) {
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;").replace("'", "&apos;");
    }

    private static String base64(byte[] b) {
        return android.util.Base64.encodeToString(b, android.util.Base64.NO_WRAP);
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
        }
        if (c < 0 && b.size() == 0) return null;
        return new String(b.toByteArray(), "UTF-8");
    }

    private static void sendText(OutputStream out, String text) throws IOException {
        sendFrame(out, 0x1, text.getBytes("UTF-8"));
    }

    private static void sendFrame(OutputStream out, int opcode, byte[] data) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        b.write(0x80 | opcode);
        int len = data.length;
        if (len <= 125) {
            b.write(0x80 | len);
        } else if (len <= 65535) {
            b.write(0x80 | 126);
            b.write((len >> 8) & 0xFF);
            b.write(len & 0xFF);
        } else {
            b.write(0x80 | 127);
            for (int i = 7; i >= 0; i--) b.write((int) (((long) len >> (8 * i)) & 0xFF));
        }
        byte[] mask = new byte[4];
        new Random().nextBytes(mask);
        b.write(mask);
        for (int i = 0; i < len; i++) b.write(data[i] ^ mask[i % 4]);
        out.write(b.toByteArray());
        out.flush();
    }

    private static byte[] readFrame(InputStream in, int[] opcodeOut) throws IOException {
        int b0 = in.read();
        if (b0 < 0) return null;
        int b1 = in.read();
        if (b1 < 0) return null;
        opcodeOut[0] = b0 & 0x0F;
        boolean masked = (b1 & 0x80) != 0;
        long len = b1 & 0x7F;
        if (len == 126) {
            len = (readByte(in) << 8) | readByte(in);
        } else if (len == 127) {
            len = 0;
            for (int i = 0; i < 8; i++) len = (len << 8) | readByte(in);
        }
        byte[] mask = null;
        if (masked) {
            mask = new byte[4];
            readFully(in, mask);
        }
        if (len > 8 * 1024 * 1024) throw new IOException("帧过大");
        byte[] data = new byte[(int) len];
        readFully(in, data);
        if (masked) for (int i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
        return data;
    }

    private static int readByte(InputStream in) throws IOException {
        int c = in.read();
        if (c < 0) throw new IOException("连接中断");
        return c;
    }

    private static void readFully(InputStream in, byte[] buf) throws IOException {
        int off = 0;
        while (off < buf.length) {
            int n = in.read(buf, off, buf.length - off);
            if (n < 0) throw new IOException("连接中断");
            off += n;
        }
    }
}
