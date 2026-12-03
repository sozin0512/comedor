package honduraite.com;

import android.Manifest;
import android.app.NotificationManager;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import com.google.firebase.messaging.FirebaseMessaging;

@CapacitorPlugin(
    name = "SessionKeepalive",
    permissions = {
        @Permission(
            alias = "microphone",
            strings = { Manifest.permission.RECORD_AUDIO }
        )
    }
)
public class SessionKeepalivePlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        String title = call.getString("title", getContext().getString(R.string.keepalive_title));
        String body = call.getString("body", getContext().getString(R.string.keepalive_body));
        boolean driverMode = Boolean.TRUE.equals(call.getBoolean("driverMode", false));
        boolean tripMode = Boolean.TRUE.equals(call.getBoolean("tripMode", false));

        Intent intent = new Intent(getContext(), SessionKeepaliveService.class);
        intent.setAction(SessionKeepaliveService.ACTION_START);
        intent.putExtra(SessionKeepaliveService.EXTRA_TITLE, title);
        intent.putExtra(SessionKeepaliveService.EXTRA_BODY, body);
        intent.putExtra(SessionKeepaliveService.EXTRA_DRIVER_MODE, driverMode);
        intent.putExtra(SessionKeepaliveService.EXTRA_TRIP_MODE, tripMode);
        JSObject gps = call.getObject("gps", null);
        if (gps != null && tripMode) {
            intent.putExtra(SessionKeepaliveService.EXTRA_GPS_CONFIG, gps.toString());
        }

        // El servicio es solo de tipo LOCATION: sin viaje/conductor o sin permiso de ubicación
        // no se inicia (evita SecurityException / ANR de startForegroundService en Android 14+).
        boolean hasLoc = androidx.core.content.ContextCompat.checkSelfPermission(getContext(), android.Manifest.permission.ACCESS_FINE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED
            || androidx.core.content.ContextCompat.checkSelfPermission(getContext(), android.Manifest.permission.ACCESS_COARSE_LOCATION) == android.content.pm.PackageManager.PERMISSION_GRANTED;
        if (!(driverMode || tripMode) || !hasLoc) {
            JSObject r = new JSObject();
            r.put("started", false);
            call.resolve(r);
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getContext().startForegroundService(intent);
        } else {
            getContext().startService(intent);
        }

        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Intent intent = new Intent(getContext(), SessionKeepaliveService.class);
        intent.setAction(SessionKeepaliveService.ACTION_STOP);
        getContext().startService(intent);
        call.resolve();
    }

    @PluginMethod
    public void hasOverlayPermission(PluginCall call) {
        com.getcapacitor.JSObject ret = new com.getcapacitor.JSObject();
        ret.put("granted", BubbleOverlayHelper.canDraw(getContext()));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestOverlayPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(getContext())) {
            Intent intent = new Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                Uri.parse("package:" + getContext().getPackageName())
            );
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getActivity().startActivity(intent);
        }
        call.resolve();
    }

    @PluginMethod
    public void isActive(PluginCall call) {
        com.getcapacitor.JSObject ret = new com.getcapacitor.JSObject();
        ret.put("nativeGps", NativeTripGps.get(getContext()).isActive());
        ret.put("active", SessionKeepaliveService.isRunning());
        ret.put("tripMode", SessionKeepaliveService.isTripMode());
        call.resolve(ret);
    }

    /** Estado del permiso de ubicación (precisa / aproximada) para el aviso en español. */
    @PluginMethod
    public void getLocationPermissionStatus(PluginCall call) {
        JSObject ret = new JSObject();
        android.content.Context c = getContext();
        boolean fine = androidx.core.content.ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_FINE_LOCATION)
            == android.content.pm.PackageManager.PERMISSION_GRANTED;
        boolean coarse = androidx.core.content.ContextCompat.checkSelfPermission(c, Manifest.permission.ACCESS_COARSE_LOCATION)
            == android.content.pm.PackageManager.PERMISSION_GRANTED;
        ret.put("fine", fine);
        ret.put("coarse", coarse);
        ret.put("nativeGps", NativeTripGps.get(c).isActive());
        call.resolve(ret);
    }

    @PluginMethod
    public void hasBatteryExemption(PluginCall call) {
        com.getcapacitor.JSObject ret = new com.getcapacitor.JSObject();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
            ret.put("granted", pm != null && pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        } else {
            ret.put("granted", true);
        }
        call.resolve(ret);
    }

    @PluginMethod
    public void requestBatteryExemption(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            PowerManager pm = (PowerManager) getContext().getSystemService(android.content.Context.POWER_SERVICE);
            if (pm != null && !pm.isIgnoringBatteryOptimizations(getContext().getPackageName())) {
                // Google Play restringe REQUEST_IGNORE_BATTERY_OPTIMIZATIONS: se abre la lista
                // de optimización de batería y el conductor elige «No optimizar» a mano.
                try {
                    Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getActivity().startActivity(intent);
                } catch (Exception e) {
                    Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                    intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getActivity().startActivity(intent);
                }
            }
        }
        call.resolve();
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
        intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getActivity().startActivity(intent);
        call.resolve();
    }

    @PluginMethod
    public void openNotificationSettings(PluginCall call) {
        Intent intent;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
            intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
        } else {
            intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
            intent.setData(Uri.parse("package:" + getContext().getPackageName()));
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getActivity().startActivity(intent);
        call.resolve();
    }

    /**
     * Android 14+ (API 34): permiso de pantalla completa / heads-up agresivo (estilo Temu).
     * En versiones anteriores se considera concedido si las notificaciones están activas.
     */
    @PluginMethod
    public void hasFullScreenIntentPermission(PluginCall call) {
        JSObject ret = new JSObject();
        boolean granted = true;
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                NotificationManager nm =
                    (NotificationManager) getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
                granted = nm != null && nm.canUseFullScreenIntent();
            }
        } catch (Exception e) {
            granted = true;
        }
        ret.put("granted", granted);
        call.resolve(ret);
    }

    /**
     * Abre el ajuste del sistema para permitir full-screen intent (notificaciones emergentes).
     */
    @PluginMethod
    public void requestFullScreenIntentPermission(PluginCall call) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                NotificationManager nm =
                    (NotificationManager) getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
                boolean already = nm != null && nm.canUseFullScreenIntent();
                if (!already) {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT);
                    intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    getActivity().startActivity(intent);
                }
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                // Fallback: ajustes de notificaciones de la app
                Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS);
                intent.putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName());
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(intent);
            }
        } catch (Exception e) {
            try {
                Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getActivity().startActivity(intent);
            } catch (Exception ignored) {}
        }
        call.resolve();
    }

    private static final String DRIVER_LOGIN_PREFS = "hr_driver_session";
    private static final String DRIVER_LOGIN_ID = "identifier";
    private static final String DRIVER_LOGIN_PW = "password";

    /** Guarda correo/teléfono y contraseña del conductor fuera del WebView. */
    @PluginMethod
    public void saveDriverLogin(PluginCall call) {
        String identifier = call.getString("identifier", "");
        String password = call.getString("password", "");
        try {
            getContext()
                .getSharedPreferences(DRIVER_LOGIN_PREFS, android.content.Context.MODE_PRIVATE)
                .edit()
                .putString(DRIVER_LOGIN_ID, identifier != null ? identifier : "")
                .putString(DRIVER_LOGIN_PW, password != null ? password : "")
                .apply();
        } catch (Exception ignored) {}
        call.resolve();
    }

    @PluginMethod
    public void loadDriverLogin(PluginCall call) {
        JSObject ret = new JSObject();
        String identifier = "";
        String password = "";
        try {
            android.content.SharedPreferences prefs = getContext()
                .getSharedPreferences(DRIVER_LOGIN_PREFS, android.content.Context.MODE_PRIVATE);
            identifier = prefs.getString(DRIVER_LOGIN_ID, "");
            password = prefs.getString(DRIVER_LOGIN_PW, "");
        } catch (Exception ignored) {}
        ret.put("identifier", identifier != null ? identifier : "");
        ret.put("password", password != null ? password : "");
        call.resolve(ret);
    }

    @PluginMethod
    public void clearDriverLogin(PluginCall call) {
        try {
            getContext()
                .getSharedPreferences(DRIVER_LOGIN_PREFS, android.content.Context.MODE_PRIVATE)
                .edit()
                .clear()
                .apply();
        } catch (Exception ignored) {}
        call.resolve();
    }

    /** Recrea el canal de viajes con tono de alarma (USAGE_ALARM). */
    @PluginMethod
    public void ensureTripAlertChannel(PluginCall call) {
        JSObject ret = new JSObject();
        try {
            HonduMessagingService.ensureWhatsAppChannel(getContext());
            ret.put("ok", true);
            ret.put("channelId", HonduMessagingService.WA_CHANNEL_ID);
        } catch (Exception e) {
            ret.put("ok", false);
            ret.put("error", e.getMessage() != null ? e.getMessage() : "error");
        }
        call.resolve(ret);
    }

    /** Token FCM actual aunque Capacitor ya haya consumido el evento registration. */
    @PluginMethod
    public void getFcmToken(PluginCall call) {
        try {
            FirebaseMessaging.getInstance()
                .getToken()
                .addOnCompleteListener((task) -> {
                    JSObject ret = new JSObject();
                    if (!task.isSuccessful() || task.getResult() == null || task.getResult().isEmpty()) {
                        ret.put("token", "");
                        Exception err = task.getException();
                        ret.put("error", err != null ? err.getMessage() : "no_token");
                        call.resolve(ret);
                        return;
                    }
                    ret.put("token", task.getResult());
                    call.resolve(ret);
                });
        } catch (Exception e) {
            JSObject ret = new JSObject();
            ret.put("token", "");
            ret.put("error", e.getMessage() != null ? e.getMessage() : "error");
            call.resolve(ret);
        }
    }

    /** Estado de notificaciones del sistema (canales / bloqueo total). */
    @PluginMethod
    public void areNotificationsEnabled(PluginCall call) {
        JSObject ret = new JSObject();
        boolean enabled = true;
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                NotificationManager nm =
                    (NotificationManager) getContext().getSystemService(android.content.Context.NOTIFICATION_SERVICE);
                enabled = nm != null && nm.areNotificationsEnabled();
            }
        } catch (Exception e) {
            enabled = true;
        }
        ret.put("enabled", enabled);
        call.resolve(ret);
    }

    @PluginMethod
    public void hasMicrophone(PluginCall call) {
        JSObject ret = new JSObject();
        boolean granted = getPermissionState("microphone") == PermissionState.GRANTED;
        ret.put("granted", granted);
        ret.put("state", granted ? "granted" : String.valueOf(getPermissionState("microphone")));
        call.resolve(ret);
    }

    @PluginMethod
    public void requestMicrophone(PluginCall call) {
        if (getPermissionState("microphone") == PermissionState.GRANTED) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            ret.put("state", "granted");
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("microphone", call, "onMicrophonePermission");
    }

    @PermissionCallback
    private void onMicrophonePermission(PluginCall call) {
        JSObject ret = new JSObject();
        boolean granted = getPermissionState("microphone") == PermissionState.GRANTED;
        ret.put("granted", granted);
        ret.put("state", granted ? "granted" : "denied");
        call.resolve(ret);
    }
}