package app.miru.tv;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * Hands a trailer to the app that owns it.
 *
 * The page plays trailers in a YouTube embed. When that embed cannot play - the studio
 * disallows it outside youtube.com, the television's WebView lacks the codec, the network
 * drops - the trailer still exists in the YouTube app the television ships with. A page in a
 * WebView cannot start another app on its own, so the trailer sheet asks here.
 */
@CapacitorPlugin(name = "Links")
public class LinksPlugin extends Plugin {
    /** The YouTube app installed on the television. */
    private static final String YOUTUBE_TV = "com.google.android.youtube.tv";

    @PluginMethod
    public void openYouTube(PluginCall call) {
        String videoId = call.getString("videoId", "");
        if (videoId == null || !videoId.matches("[A-Za-z0-9_-]{6,}")) {
            call.reject("That trailer has no video to open.");
            return;
        }
        Context context = getContext();
        if (context == null) {
            call.reject("Miru cannot open another app right now.");
            return;
        }
        // The app's own scheme first: it lands on the video itself, with no redirect through
        // youtube.com and no prompt asking which app should handle a web address.
        if (start(context, new Intent(Intent.ACTION_VIEW, Uri.parse("vnd.youtube:" + videoId)), YOUTUBE_TV)) {
            call.resolve();
            return;
        }
        String page = "https://www.youtube.com/watch?v=" + videoId;
        if (start(context, new Intent(Intent.ACTION_VIEW, Uri.parse(page)), YOUTUBE_TV)) {
            call.resolve();
            return;
        }
        // Without that app, any installed handler for the video's page is better than nothing:
        // a television may watch YouTube through another client.
        if (start(context, new Intent(Intent.ACTION_VIEW, Uri.parse(page)), null)) {
            call.resolve();
            return;
        }
        call.reject("YouTube is not installed on this television.");
    }

    /**
     * Starts the intent, or reports that nothing on the device answered it.
     *
     * Whether a handler exists is asked by trying, not with resolveActivity(): Miru targets a
     * recent SDK, and from Android 11 package visibility hides other apps from a query - while
     * starting an activity in one is still allowed. A query here would answer "no" for every
     * television, including the ones with YouTube installed.
     */
    private static boolean start(Context context, Intent intent, String packageName) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (packageName != null) intent.setPackage(packageName);
        try {
            context.startActivity(intent);
            return true;
        } catch (Exception ignored) {
            // A handler that refuses the intent leaves the next attempt to try.
            return false;
        }
    }
}
