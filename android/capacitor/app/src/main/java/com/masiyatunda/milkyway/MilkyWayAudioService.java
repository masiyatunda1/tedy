package com.masiyatunda.milkyway;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;

public final class MilkyWayAudioService extends Service {
    static final String ACTION_SYNC = "com.masiyatunda.milkyway.action.SYNC_BACKGROUND_AUDIO";
    static final String EXTRA_MEDIA_ACTIVE = "media_active";
    static final String EXTRA_MICROPHONE_ACTIVE = "microphone_active";

    private static final String CHANNEL_ID = "milkyway_background_audio";
    private static final int NOTIFICATION_ID = 4107;
    private PowerManager.WakeLock microphoneWakeLock;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || !ACTION_SYNC.equals(intent.getAction())) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        boolean mediaActive = intent.getBooleanExtra(EXTRA_MEDIA_ACTIVE, false);
        boolean microphoneActive = intent.getBooleanExtra(EXTRA_MICROPHONE_ACTIVE, false);
        if (!mediaActive && !microphoneActive) {
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        if (microphoneActive && checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Log.e("MilkyWayAudio", "Background microphone service requested without RECORD_AUDIO permission.");
            stopSelf(startId);
            return START_NOT_STICKY;
        }

        try {
            int serviceType = 0;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (mediaActive) serviceType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && microphoneActive) {
                    serviceType |= ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE;
                }
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R
                || (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && serviceType != 0)) {
                startForeground(NOTIFICATION_ID, buildNotification(microphoneActive), serviceType);
            } else {
                startForeground(NOTIFICATION_ID, buildNotification(microphoneActive));
            }
            updateMicrophoneWakeLock(microphoneActive);
        } catch (RuntimeException error) {
            Log.e("MilkyWayAudio", "Could not promote background audio service.", error);
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        return START_NOT_STICKY;
    }

    private Notification buildNotification(boolean microphoneActive) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager != null) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "MilkyWay background audio", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Shows when MilkyWay audio or a call is active in the background.");
            manager.createNotificationChannel(channel);
        }

        Intent launchIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent contentIntent = launchIntent == null ? null : PendingIntent.getActivity(
            this,
            0,
            launchIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0));
        Notification.Builder builder = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            ? new Notification.Builder(this, CHANNEL_ID)
            : new Notification.Builder(this).setPriority(Notification.PRIORITY_LOW);
        builder
            .setContentTitle("MilkyWay audio active")
            .setContentText(microphoneActive ? "Your audio call is continuing." : "Audio playback is continuing.")
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setCategory(microphoneActive ? Notification.CATEGORY_CALL : Notification.CATEGORY_TRANSPORT)
            .setOngoing(true)
            .setOnlyAlertOnce(true);
        if (contentIntent != null) builder.setContentIntent(contentIntent);
        return builder.build();
    }

    private void updateMicrophoneWakeLock(boolean active) {
        if (active) {
            if (microphoneWakeLock == null) {
                PowerManager powerManager = getSystemService(PowerManager.class);
                if (powerManager != null) {
                    microphoneWakeLock = powerManager.newWakeLock(
                        PowerManager.PARTIAL_WAKE_LOCK, getPackageName() + ":MilkyWayAudioCall");
                    microphoneWakeLock.setReferenceCounted(false);
                }
            }
            if (microphoneWakeLock != null && !microphoneWakeLock.isHeld()) microphoneWakeLock.acquire();
        } else if (microphoneWakeLock != null && microphoneWakeLock.isHeld()) {
            microphoneWakeLock.release();
        }
    }

    @Override
    public void onDestroy() {
        updateMicrophoneWakeLock(false);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
