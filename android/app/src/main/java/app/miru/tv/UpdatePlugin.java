package app.miru.tv;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;

@CapacitorPlugin(name = "Updater")
public class UpdatePlugin extends Plugin {
    /**
     * The staged APK lives in the app's files directory, never the cache: Android may
     * clear the cache while the TV installer is still reading the file, and a failed
     * install leaves the viewer without a working Miru.
     */
    static final String STAGED_APK = "miru-update.apk";

    static File stagedApk(Context context) {
        return new File(context.getFilesDir(), STAGED_APK);
    }

    /** A truncated or HTML error page handed to the installer fails and can strand the app. */
    private static boolean looksLikeApk(File file) {
        try (InputStream head = new FileInputStream(file)) {
            byte[] magic = new byte[4];
            if (head.read(magic) != magic.length) return false;
            return magic[0] == 0x50 && magic[1] == 0x4B && magic[2] == 0x03 && magic[3] == 0x04;
        } catch (Exception error) {
            return false;
        }
    }

    /** Updates come from the Miru server on the home network, with HTTPS allowed for hosted installs. */
    private static boolean isTrustedUpdateUrl(String address) {
        try {
            Uri uri = Uri.parse(address);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            String path = uri.getPath();
            return "https".equalsIgnoreCase(scheme) && isTrustedHost(host)
                && path != null && path.toLowerCase(java.util.Locale.ROOT).endsWith(".apk");
        } catch (Exception ignored) {
            return false;
        }
    }

    private static boolean isTrustedHost(String host) {
        if (host == null) return false;
        String value = host.toLowerCase(java.util.Locale.ROOT);
        return "github.com".equals(value)
            || "api.github.com".equals(value)
            || "raw.githubusercontent.com".equals(value)
            || value.endsWith(".githubusercontent.com");
    }

    private static boolean validSha256(String value) {
        return value != null && value.matches("(?i)[0-9a-f]{64}");
    }

    private static byte[] parseHex(String value) {
        byte[] bytes = new byte[value.length() / 2];
        for (int i = 0; i < bytes.length; i++) {
            int high = Character.digit(value.charAt(i * 2), 16);
            int low = Character.digit(value.charAt(i * 2 + 1), 16);
            if (high < 0 || low < 0) throw new IllegalArgumentException("Invalid SHA-256 checksum.");
            bytes[i] = (byte) ((high << 4) + low);
        }
        return bytes;
    }

    @PluginMethod
    public void consumeInstallResult(PluginCall call) {
        JSObject result = new JSObject();
        Context context = getContext();
        if (context == null) {
            result.put("version", "");
            call.resolve(result);
            return;
        }
        result.put(
            "version",
            context.getSharedPreferences("miru.updater", Context.MODE_PRIVATE).getString("installedVersion", "")
        );
        context.getSharedPreferences("miru.updater", Context.MODE_PRIVATE)
            .edit()
            .remove("installedVersion")
            .apply();
        call.resolve(result);
    }

    @PluginMethod
    public void install(PluginCall call) {
        String url = call.getString("url", "");
        String expectedSha = call.getString("sha256", "");
        long expectedSize = call.getData().optLong("size", -1L);
        if (url == null || !isTrustedUpdateUrl(url) || !validSha256(expectedSha) || expectedSize <= 0) {
            call.reject("The update address or its integrity information is invalid.");
            return;
        }
        if (getContext() == null) {
            call.reject("Miru cannot install an update right now.");
            return;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent settings = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
            settings.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(settings);
            call.reject("Allow Miru to install updates, then choose Install update again.");
            return;
        }

        HttpURLConnection connection = null;
        File file = stagedApk(getContext());
        try {
            connection = (HttpURLConnection) new URL(url).openConnection();
            connection.setInstanceFollowRedirects(true);
            connection.setConnectTimeout(20000);
            connection.setReadTimeout(120000);
            connection.setRequestProperty("User-Agent", "Miru");
            connection.connect();
            int status = connection.getResponseCode();
            if (status < 200 || status >= 300) {
                call.reject("The update could not be downloaded (HTTP " + status + ").");
                return;
            }
            if (!"https".equalsIgnoreCase(connection.getURL().getProtocol()) || !isTrustedHost(connection.getURL().getHost())) {
                call.reject("The update redirected to an untrusted address.");
                return;
            }
            // A half-written copy from an earlier attempt would be installed as-is.
            if (file.exists() && !file.delete()) {
                call.reject("Miru could not clear the previous update download.");
                return;
            }
            long length = connection.getContentLengthLong();
            if (length > 0 && length != expectedSize) {
                call.reject("The update size does not match the manifest.");
                return;
            }
            long received = 0;
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            try (InputStream input = connection.getInputStream(); FileOutputStream output = new FileOutputStream(file)) {
                byte[] buffer = new byte[16384];
                int reported = -1;
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (received + count > expectedSize) {
                        throw new IllegalStateException("The update is larger than the manifest allows.");
                    }
                    output.write(buffer, 0, count);
                    digest.update(buffer, 0, count);
                    received += count;
                    int percent = (int) Math.min(100, received * 100 / expectedSize);
                    if (percent != reported) {
                        reported = percent;
                        JSObject event = new JSObject();
                        event.put("percent", percent);
                        event.put("received", received);
                        event.put("total", expectedSize);
                        notifyListeners("progress", event);
                    }
                }
                output.getFD().sync();
            }
            if (received != expectedSize) {
                file.delete();
                call.reject("The update download was incomplete. Choose Install update again.");
                return;
            }
            if (!MessageDigest.isEqual(
                digest.digest(),
                parseHex(expectedSha)
            )) {
                file.delete();
                call.reject("The update checksum did not match the manifest. The file was discarded.");
                return;
            }
            if (!looksLikeApk(file)) {
                file.delete();
                call.reject("The downloaded update is not a valid APK. Choose Install update again.");
                return;
            }
            Uri uri = FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", file);
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            call.resolve();
        } catch (Exception error) {
            if (file.exists()) file.delete();
            call.reject(error.getMessage() == null ? "The update could not be installed." : error.getMessage());
        } finally {
            if (connection != null) connection.disconnect();
        }
    }
}
