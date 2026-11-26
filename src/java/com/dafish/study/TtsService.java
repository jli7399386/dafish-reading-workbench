package com.dafish.study;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.IBinder;

/** 朗读时保持进程存活 + 通知栏控制（可在设置里关闭） */
public class TtsService extends Service {

    public static final String CH = "dafish_tts";
    public static final int ID = 4101;
    public static final String ACTION_BG = "com.dafish.study.BG_ACTION";
    public static boolean running = false;

    public static void start(Context c, String title) {
        try {
            Intent i = new Intent(c, TtsService.class);
            i.putExtra("title", title == null ? "" : title);
            if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (Exception ignored) {}
    }

    public static void stop(Context c) {
        try { c.stopService(new Intent(c, TtsService.class)); } catch (Exception ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        running = true;
        try {
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(CH, "朗读", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
                if (nm != null) nm.createNotificationChannel(ch);
            }
        } catch (Exception ignored) {}
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String title = intent == null ? "" : intent.getStringExtra("title");
        try {
            Notification.Builder b;
            if (Build.VERSION.SDK_INT >= 26) b = new Notification.Builder(this, CH);
            else b = new Notification.Builder(this);
            b.setContentTitle("大肥鱼书房 · 朗读中")
             .setContentText(title == null ? "" : title)
             .setSmallIcon(android.R.drawable.ic_media_play)
             .setOngoing(true)
             .setContentIntent(action("open"))
             .addAction(new Notification.Action.Builder(null, "暂停/继续", action("toggle")).build())
             .addAction(new Notification.Action.Builder(null, "停止", action("stop")).build());
            startForeground(ID, b.build());
        } catch (Exception ignored) {}
        return START_STICKY;
    }

    private PendingIntent action(String what) {
        Intent i = new Intent(ACTION_BG);
        i.setPackage(getPackageName());
        i.putExtra("what", what);
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= 23) flags |= PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(this, what.hashCode(), i, flags);
    }

    @Override
    public void onDestroy() {
        running = false;
        try { stopForeground(true); } catch (Exception ignored) {}
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
