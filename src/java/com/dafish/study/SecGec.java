package com.dafish.study;

import java.security.MessageDigest;

/**
 * Edge Read Aloud 的 Sec-MS-GEC v2 令牌：
 *   结果 = 大写HEX(CS64 校验) + "-" + 大写HEX(SHA256)
 * 输入 = "Copyright (C) Microsoft Corporation. All rights reserved." + ticks + token
 * （照 msedge-tts 2.1.1 的 SecMsGec.js 逐行移植）
 */
public class SecGec {

    private static final String EDGE_COPYRIGHT = "Copyright (C) Microsoft Corporation. All rights reserved.";
    private static final int[] SWAP_FIRST_WORD = {0xEF0569FB, 0x76F50F34, 0xC3EFEA97};
    private static final int[] SWAP_SECOND_WORD = {0xC31713DB, 0x1881CE3C, 0x35BD1EC9};
    private static final int[] MIX_FIRST_WORD = {0xCF98B111, 0x87085B9F, 0x12CEB96D, 0x257E1D83};
    private static final int[] MIX_SECOND_WORD = {0xA27416F5, 0xD38396FF, 0x7C932B89, 0xBFA49F69};

    public static String token(String ticksAndToken) {
        try {
            byte[] message = (EDGE_COPYRIGHT + ticksAndToken).getBytes("US-ASCII");
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(message);
            byte[] checksum = cs64(message, digest);
            return hex(checksum) + "-" + hex(digest);
        } catch (Exception e) {
            return "";
        }
    }

    private static byte[] cs64(byte[] message, byte[] digest) {
        int firstKey = leU32(digest, 0) | 1;
        int secondKey = leU32(digest, 4) | 1;

        int paddedLen = ((message.length + 7) / 8) * 8;
        byte[] padded = new byte[paddedLen];
        System.arraycopy(message, 0, padded, 0, message.length);

        int swapSum = 0, lastSwap = 0, mix = 0, mixSum = 0;
        for (int off = 0; off < paddedLen; off += 8) {
            int firstWord = leU32(padded, off);
            int secondWord = leU32(padded, off + 4);

            int firstSwap = swapTerm(firstWord, firstKey, SWAP_FIRST_WORD);
            lastSwap = swapTerm(secondWord, secondKey, SWAP_SECOND_WORD);
            swapSum = swapSum + firstSwap + lastSwap;

            mix = swapAndMultiply(mix + firstWord * firstKey, MIX_FIRST_WORD);
            mixSum = mixSum + mix;
            mix = swapAndMultiply(mix + secondWord * secondKey, MIX_SECOND_WORD);
            mixSum = mixSum + mix;
        }

        byte[] out = new byte[8];
        putLeU32(out, 0, lastSwap ^ mix);
        putLeU32(out, 4, swapSum ^ mixSum);
        return out;
    }

    private static int swapTerm(int word, int key, int[] m) {
        int sum = word * key + swapHalves(word) * m[0];
        int product = swapHalves(sum) * m[1];
        return swapHalves(product) * m[2] + product;
    }

    private static int swapAndMultiply(int value, int[] mults) {
        for (int i = 0; i < mults.length; i++) {
            value = swapHalves(value) * mults[i];
        }
        return value;
    }

    private static int swapHalves(int v) {
        return (v << 16) | (v >>> 16);
    }

    private static int leU32(byte[] b, int i) {
        return (b[i] & 0xFF) | ((b[i + 1] & 0xFF) << 8) | ((b[i + 2] & 0xFF) << 16) | ((b[i + 3] & 0xFF) << 24);
    }

    private static void putLeU32(byte[] b, int i, int v) {
        b[i] = (byte) (v & 0xFF);
        b[i + 1] = (byte) ((v >>> 8) & 0xFF);
        b[i + 2] = (byte) ((v >>> 16) & 0xFF);
        b[i + 3] = (byte) ((v >>> 24) & 0xFF);
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < b.length; i++) {
            String s = Integer.toHexString(b[i] & 0xFF);
            if (s.length() == 1) sb.append('0');
            sb.append(s);
        }
        return sb.toString().toUpperCase();
    }
}
