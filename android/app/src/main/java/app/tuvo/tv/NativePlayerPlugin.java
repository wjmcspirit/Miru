package app.tuvo.tv;

import android.app.Activity;
import android.content.Context;
import android.graphics.Color;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.util.Log;
import android.util.TypedValue;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.WebView;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackGroup;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.datasource.DefaultDataSource;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.SeekParameters;
import androidx.media3.exoplayer.audio.AudioCapabilities;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;
import androidx.media3.ui.SubtitleView;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;
import java.util.Iterator;
import java.util.List;
import java.util.Map;

@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {
    private static final String TAG = "TuvoPlayer";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private ExoPlayer player;
    private PlayerView view;
    private String mediaUrl = "";
    private String mediaMime = "";
    private String mediaSubtitle = "";
    /** One retry of the same address with the other container: see onPlayerError. */
    private boolean retriedContainer = false;
    /**
     * The token the screen started this player with, reported with every state change.
     *
     * A player is released and replaced for every new attempt, but a report it queued just before
     * being released can still arrive after the replacement is playing - and an error from the
     * player that was replaced then lands on a picture that is running fine. The screen knows
     * which attempt it started, so each report carries the token and the stale one is ignored.
     */
    private volatile String session = "";
    private String cueSize = "medium";
    private float cueRaise = 8f;
    /** The viewer's picture fit, kept across a new player until it reports for the first time. */
    private String aspectMode = "auto";
    private boolean ticking = false;
    private boolean revealed = false;

    private final Runnable tick = new Runnable() {
        @Override
        public void run() {
            if (player == null) {
                ticking = false;
                return;
            }
            publish(null);
            watchForStall();
            handler.postDelayed(this, 400);
        }
    };

    /* A seek on some televisions leaves the player "ready" and "playing" while nothing moves: the
       sound is handed straight to the set's own audio hardware (Dolby Digital passthrough), and after
       the jump that hardware stops keeping time, so the picture waits on a clock that never
       advances. Nothing reports an error, so this watches the playhead itself. A playhead that has
       not moved for three seconds while the player says it is playing is prepared again at the same
       place, which opens the audio output afresh. It is tried at most twice a minute. */
    private long stallPosition = -1;
    private long stallSince = 0;
    private long lastRecover = 0;
    private int recoveries = 0;

    private void watchForStall() {
        ExoPlayer exo = player;
        if (exo == null || mediaUrl.isEmpty()) return;
        long now = System.currentTimeMillis();
        boolean running = exo.getPlayWhenReady()
            && exo.getPlaybackState() == Player.STATE_READY
            && exo.getPlaybackSuppressionReason() == Player.PLAYBACK_SUPPRESSION_REASON_NONE;
        long position = Math.max(0L, exo.getCurrentPosition());
        if (!running || exo.isCurrentMediaItemLive() || Math.abs(position - stallPosition) > 250) {
            stallPosition = position;
            stallSince = now;
            return;
        }
        if (now - stallSince < 3000) return;
        long duration = exo.getDuration();
        if (duration > 0 && duration - position < 5000) return;
        if (now - lastRecover > 60000) recoveries = 0;
        stallSince = now;
        if (recoveries >= 2) return;
        recoveries += 1;
        lastRecover = now;
        Log.w(TAG, "playhead stalled at " + position + "ms while playing; preparing again (" + recoveries + ")");
        // Stopping keeps the playlist (the queued episodes) and closes the audio output; the same
        // item and place are then prepared again.
        int index = exo.getCurrentMediaItemIndex();
        exo.stop();
        exo.seekTo(index, position);
        exo.prepare();
        exo.play();
    }

    private final Player.Listener listener = new Player.Listener() {
        @Override
        public void onPlaybackStateChanged(int state) {
            publish(null);
        }

        @Override
        public void onIsPlayingChanged(boolean playing) {
            publish(null);
        }

        @Override
        public void onRenderedFirstFrame() {
            reveal();
        }

        @Override
        public void onMediaItemTransition(MediaItem mediaItem, int reason) {
            // The playlist carried the picture into the episode that was queued while the last
            // one played. The screen listens for this report to follow it without rebuilding a
            // player: no new surface and no black frame stand between the two episodes.
            publish(null);
        }

        @Override
        public void onPlayerError(PlaybackException error) {
            // A live channel whose address is really an HLS playlist is refused by every
            // progressive extractor (ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED): the server's own
            // address for a tuner channel carries no .m3u8 suffix, so the plan guessed MPEG-TS.
            // The same address is tried once more as HLS before the failure is reported.
            if (!retriedContainer && error.errorCode == PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED) {
                retriedContainer = true;
                String retryMime = isHls(mediaMime) ? "" : MimeTypes.APPLICATION_M3U8;
                Log.i(TAG, "retrying " + redact(mediaUrl) + " as " + (retryMime.isEmpty() ? "a sniffed container" : retryMime));
                if (retry(retryMime)) return;
            }
            String detail = error.getErrorCodeName();
            if (error.getMessage() != null) detail = detail + ": " + error.getMessage();
            Log.e(TAG, detail, error);
            publish(detail);
        }
    };

    private static boolean isHls(String mime) {
        return MimeTypes.APPLICATION_M3U8.equalsIgnoreCase(mime)
            || "application/x-mpegurl".equalsIgnoreCase(mime)
            || "application/vnd.apple.mpegurl".equalsIgnoreCase(mime);
    }

    private static String redact(String url) {
        return url.replaceAll("([?&]api_key=)[^&]*", "$1…");
    }

    @PluginMethod
    public void play(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("Missing playback address.");
            return;
        }
        double start = call.getDouble("startSeconds", 0d);
        String subtitle = call.getString("subtitleUrl", "");
        String mimeType = call.getString("mimeType", "");
        session = call.getString("session", "");
        JSObject headers = call.getObject("headers", new JSObject());
        Activity activity = getActivity();
        if (activity == null) {
            call.reject("TUVO is not on screen.");
            return;
        }
        activity.runOnUiThread(() -> {
            try {
                ensureView(activity);
                applyAspect();
                releasePlayer();
                Map<String, String> headerMap = new HashMap<>();
                Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    String value = headers.getString(key);
                    if (value != null) headerMap.put(key, value);
                }
                DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory();
                http.setAllowCrossProtocolRedirects(true);
                http.setUserAgent("TUVO");
                http.setDefaultRequestProperties(headerMap);
                DefaultDataSource.Factory data = new DefaultDataSource.Factory(activity, http);
                DefaultExtractorsFactory extractors = new DefaultExtractorsFactory()
                    .setTsExtractorFlags(DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES);
                DefaultMediaSourceFactory mediaSources = new DefaultMediaSourceFactory(data, extractors);
                final boolean decodeAudio = decodesSurroundItself(activity);
                DefaultRenderersFactory renderers = new DefaultRenderersFactory(activity) {
                    @Override
                    protected AudioSink buildAudioSink(Context context, boolean enableFloatOutput, boolean enableAudioTrackPlaybackParams) {
                        // With the set's own decoder doing the work, the sound is offered to the audio
                        // output as plain PCM, not as Dolby Digital for the set's hardware to unpack.
                        // The builder must be made without a context for that: given one, it asks the
                        // device what it can pass through and ignores the capabilities set here.
                        DefaultAudioSink.Builder sink = decodeAudio
                            ? new DefaultAudioSink.Builder().setAudioCapabilities(AudioCapabilities.DEFAULT_AUDIO_CAPABILITIES)
                            : new DefaultAudioSink.Builder(context);
                        sink.setEnableFloatOutput(enableFloatOutput)
                            .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams);
                        return sink.build();
                    }
                };
                renderers.setEnableDecoderFallback(true);
                renderers.setMediaCodecSelector(safeDecoders());
                ExoPlayer exo = new ExoPlayer.Builder(activity)
                    .setRenderersFactory(renderers)
                    .setMediaSourceFactory(mediaSources)
                    .setLoadControl(roomyBuffers())
                    .build();
                player = exo;
                // Forward and Back land on the nearest keyframe instead of decoding every frame
                // from the one before the target. On a long-GOP or high-bitrate file the exact
                // seek is what freezes the picture for seconds; a keyframe is within a few
                // seconds of the target, which is all a 10 or 30 second skip promises.
                exo.setSeekParameters(SeekParameters.CLOSEST_SYNC);
                exo.setVideoChangeFrameRateStrategy(C.VIDEO_CHANGE_FRAME_RATE_STRATEGY_OFF);
                exo.setTrackSelectionParameters(calmTracks(exo.getTrackSelectionParameters()));
                try {
                    exo.setWakeMode(C.WAKE_MODE_NETWORK);
                } catch (RuntimeException ignored) {
                    /* Playback continues if the device refuses a wake lock. */
                }
                String mime = mimeType == null ? "" : mimeType.trim();
                MediaItem item = mediaItem(url, mime, subtitle);
                exo.setMediaItem(item, Math.max(0L, (long) (start * 1000)));
                // The playlist is a run of episodes: the end of one item is the start of the
                // next, not a finished picture waiting for a press.
                exo.setPauseAtEndOfMediaItems(false);
                exo.addListener(listener);
                mediaUrl = url;
                mediaMime = mime;
                mediaSubtitle = subtitle == null ? "" : subtitle;
                retriedContainer = false;
                Log.i(TAG, "play " + redact(url) + " mime=" + (mime.isEmpty() ? "none" : mime));
                view.setPlayer(exo);
                view.setVisibility(View.VISIBLE);
                revealed = false;
                // Keep the WebView opaque and dark until ExoPlayer renders its first
                // frame (see onRenderedFirstFrame). isPlaying can turn true before
                // any frame is exposed, and revealing early exposes the stale web
                // page plus the WebView's native video placeholder beneath it.
                WebView webView = getBridge() == null ? null : getBridge().getWebView();
                if (webView != null) webView.setBackgroundColor(Color.parseColor("#09090b"));
                exo.prepare();
                exo.play();
                applyCueStyle();
                activity.getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                if (!ticking) {
                    ticking = true;
                    handler.post(tick);
                }
                call.resolve();
            } catch (Exception error) {
                Log.e(TAG, "Playback could not start.", error);
                if (view != null) view.setPlayer(null);
                releasePlayer();
                WebView webView = getBridge() == null ? null : getBridge().getWebView();
                if (webView != null) webView.setBackgroundColor(Color.parseColor("#09090b"));
                call.reject(error.getMessage() == null ? "Playback could not start." : error.getMessage());
            }
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        runPlayer(call, () -> player.pause());
    }

    @PluginMethod
    public void resume(PluginCall call) {
        runPlayer(call, () -> player.play());
    }

    /**
     * Put the episode that follows into this player's own playlist.
     *
     * A playlist is what makes the handoff seamless: ExoPlayer prepares the next item while the
     * current one plays, so the move between them is a change of source inside one player rather
     * than a new player, a new surface and a black screen. Only one item is ever queued, so a plan
     * that changed cannot play twice, and the item carries the id the screen knows it by.
     */
    @PluginMethod
    public void queueNext(PluginCall call) {
        String url = call.getString("url");
        if (url == null || url.isEmpty()) {
            call.reject("Missing playback address.");
            return;
        }
        String itemId = call.getString("itemId", "");
        String mimeType = call.getString("mimeType", "");
        Activity activity = getActivity();
        if (activity == null || player == null) {
            JSObject result = new JSObject();
            result.put("queued", false);
            call.resolve(result);
            return;
        }
        activity.runOnUiThread(() -> {
            boolean queued = false;
            if (player != null) {
                int current = player.getCurrentMediaItemIndex();
                int count = player.getMediaItemCount();
                if (count > current + 1) player.removeMediaItems(current + 1, count);
                MediaItem item = mediaItem(url, mimeType == null ? "" : mimeType, "")
                    .buildUpon()
                    .setMediaId(itemId == null ? "" : itemId)
                    .build();
                player.addMediaItem(item);
                player.setPauseAtEndOfMediaItems(false);
                player.prepare();
                queued = true;
                Log.i(TAG, "queue " + redact(url));
            }
            JSObject result = new JSObject();
            result.put("queued", queued);
            call.resolve(result);
        });
    }

    /** Take a queued episode back out of the playlist, leaving the one playing alone. */
    @PluginMethod
    public void clearQueue(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null || player == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            if (player != null) {
                int current = player.getCurrentMediaItemIndex();
                int count = player.getMediaItemCount();
                if (count > current + 1) player.removeMediaItems(current + 1, count);
            }
            call.resolve();
        });
    }

    /** Move into the queued episode now, without opening a second player. */
    @PluginMethod
    public void next(PluginCall call) {
        runPlayer(call, () -> {
            if (player.getCurrentMediaItemIndex() < player.getMediaItemCount() - 1) {
                player.seekToNextMediaItem();
                player.play();
            }
        });
    }

    @PluginMethod
    public void seek(PluginCall call) {
        double seconds = call.getDouble("seconds", 0d);
        runPlayer(call, () -> player.seekTo(Math.max(0L, (long) (seconds * 1000))));
    }

    @PluginMethod
    public void aspectRatio(PluginCall call) {
        String mode = call.getString("mode", "auto");
        aspectMode = mode == null || mode.isEmpty() ? "auto" : mode;
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            applyAspect();
            call.resolve();
        });
    }

    @PluginMethod
    public void rate(PluginCall call) {
        Double rateValue = call.getDouble("rate", 1d);
        float rate = rateValue == null ? 1f : rateValue.floatValue();
        runPlayer(call, () -> player.setPlaybackSpeed(rate));
    }

    @PluginMethod
    public void volume(PluginCall call) {
        Double volumeValue = call.getDouble("volume", 1d);
        float volume = volumeValue == null ? 1f : volumeValue.floatValue();
        runPlayer(call, () -> player.setVolume(Math.max(0f, Math.min(1f, volume))));
    }

    @PluginMethod
    public void subtitle(PluginCall call) {
        String url = call.getString("url", "");
        Activity activity = getActivity();
        if (activity == null || player == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            if (player == null || mediaUrl.isEmpty()) {
                call.resolve();
                return;
            }
            long position = Math.max(0L, player.getCurrentPosition());
            boolean playing = player.isPlaying();
            MediaItem.Builder item = new MediaItem.Builder().setUri(mediaUrl);
            if (url != null && !url.isEmpty()) item.setSubtitleConfigurations(sidecar(url));
            player.setMediaItem(item.build(), position);
            player.prepare();
            if (playing) player.play();
            call.resolve();
        });
    }

    @PluginMethod
    public void subtitleStyle(PluginCall call) {
        String size = call.getString("size", "medium");
        Double raise = call.getDouble("raise", 8d);
        cueSize = size == null || size.isEmpty() ? "medium" : size;
        cueRaise = raise == null ? 8f : raise.floatValue();
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            applyCueStyle();
            call.resolve();
        });
    }

    @PluginMethod
    public void selectAudio(PluginCall call) {
        int ordinal = call.getInt("ordinal", 0);
        selectTrack(call, C.TRACK_TYPE_AUDIO, ordinal);
    }

    @PluginMethod
    public void selectText(PluginCall call) {
        int ordinal = call.getInt("ordinal", -1);
        selectTrack(call, C.TRACK_TYPE_TEXT, ordinal);
    }

    /** Whether Dolby Digital goes straight to the television (for a soundbar) instead of being decoded here. */
    @PluginMethod
    public void getPassthrough(PluginCall call) {
        boolean on = getContext().getSharedPreferences("tuvo_player", Context.MODE_PRIVATE).getBoolean("passthrough", false);
        JSObject result = new JSObject();
        result.put("enabled", on);
        call.resolve(result);
    }

    /** Choose Dolby passthrough; it takes effect the next time something starts playing. */
    @PluginMethod
    public void setPassthrough(PluginCall call) {
        boolean on = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        getContext().getSharedPreferences("tuvo_player", Context.MODE_PRIVATE).edit().putBoolean("passthrough", on).apply();
        call.resolve();
    }

    /** Whether a hardware or software decoder on this device advertises H.265 (video/hevc). */
    @PluginMethod
    public void hevcSupported(PluginCall call) {
        boolean supported = false;
        try {
            MediaCodecList codecs = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
            for (MediaCodecInfo codec : codecs.getCodecInfos()) {
                if (codec.isEncoder()) continue;
                for (String type : codec.getSupportedTypes()) {
                    if ("video/hevc".equalsIgnoreCase(type)) {
                        supported = true;
                        break;
                    }
                }
                if (supported) break;
            }
        } catch (Throwable error) {
            Log.w(TAG, "Could not read the device's HEVC decoders", error);
        }
        JSObject result = new JSObject();
        result.put("supported", supported);
        call.resolve(result);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Activity activity = getActivity();
        if (activity == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            teardown(activity);
            call.resolve();
        });
    }

    private void selectTrack(PluginCall call, int type, int ordinal) {
        Activity activity = getActivity();
        if (activity == null || player == null) {
            JSObject result = new JSObject();
            result.put("selected", false);
            call.resolve(result);
            return;
        }
        activity.runOnUiThread(() -> {
            boolean selected = false;
            if (player != null) {
                Tracks tracks = player.getCurrentTracks();
                androidx.media3.common.TrackSelectionParameters.Builder builder = player.getTrackSelectionParameters().buildUpon();
                builder.clearOverridesOfType(type);
                if (ordinal < 0) {
                    builder.setTrackTypeDisabled(type, true);
                    selected = true;
                } else {
                    builder.setTrackTypeDisabled(type, false);
                    int seen = 0;
                    for (Tracks.Group group : tracks.getGroups()) {
                        if (group.getType() != type) continue;
                        TrackGroup media = group.getMediaTrackGroup();
                        if (ordinal < seen + media.length) {
                            builder.setOverrideForType(new TrackSelectionOverride(media, ordinal - seen));
                            selected = true;
                            break;
                        }
                        seen += media.length;
                    }
                }
                if (selected) player.setTrackSelectionParameters(builder.build());
            }
            JSObject result = new JSObject();
            result.put("selected", selected);
            call.resolve(result);
        });
    }

    private void runPlayer(PluginCall call, Runnable action) {
        Activity activity = getActivity();
        if (activity == null || player == null) {
            call.resolve();
            return;
        }
        activity.runOnUiThread(() -> {
            if (player != null) action.run();
            call.resolve();
        });
    }

    private void ensureView(Activity activity) {
        if (view != null && view.isAttachedToWindow()) return;
        if (view != null) {
            ViewGroup oldParent = view.getParent() instanceof ViewGroup ? (ViewGroup) view.getParent() : null;
            if (oldParent != null) oldParent.removeView(view);
            view = null;
        }
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView == null || !(webView.getParent() instanceof ViewGroup)) {
            throw new IllegalStateException("TUVO is not on screen.");
        }
        ViewGroup parent = (ViewGroup) webView.getParent();
        PlayerView created = (PlayerView) activity.getLayoutInflater().inflate(R.layout.native_player, parent, false);
        created.setUseController(false);
        created.setControllerAutoShow(false);
        created.setUseArtwork(false);
        created.setShowBuffering(PlayerView.SHOW_BUFFERING_NEVER);
        created.setShutterBackgroundColor(Color.BLACK);
        created.setKeepContentOnPlayerReset(false);
        created.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        created.setBackgroundColor(Color.BLACK);
        created.setVisibility(View.GONE);
        parent.addView(created, 0);
        view = created;
    }

    /** The media item for an address, named by the plan's mime or by what the address looks like. */
    private MediaItem mediaItem(String url, String mime, String subtitle) {
        MediaItem.Builder item = new MediaItem.Builder().setUri(url);
        String lower = url.toLowerCase(Locale.US);
        if (isHls(mime) || (mime.isEmpty() && lower.contains(".m3u8"))) {
            // Only this spelling makes DefaultMediaSourceFactory build an HLS source; the
            // `application/vnd.apple.mpegurl` spelling is read as a progressive file.
            item.setMimeType(MimeTypes.APPLICATION_M3U8);
        } else if (!mime.isEmpty()) {
            item.setMimeType(mime);
        } else if (lower.contains("livestreamfiles") || lower.contains(".ts") || lower.contains("mpegts")) {
            item.setMimeType(MimeTypes.VIDEO_MP2T);
        } else if (lower.contains(".mp4") || lower.contains(".m4v")) {
            item.setMimeType(MimeTypes.VIDEO_MP4);
        } else if (lower.contains(".mkv")) {
            item.setMimeType(MimeTypes.VIDEO_MATROSKA);
        }
        if (subtitle != null && !subtitle.isEmpty()) item.setSubtitleConfigurations(sidecar(subtitle));
        return item.build();
    }

    /**
     * Prepares the same address again with the other container, at the position it had reached.
     * The plan and the address can disagree about whether a live channel is an HLS playlist or a
     * raw transport stream, and the server's address for a tuner channel often carries no suffix
     * to say which. Returns false when there is nothing to retry with.
     */
    private boolean retry(String mime) {
        if (player == null || mediaUrl.isEmpty()) return false;
        MediaItem item = mediaItem(mediaUrl, mime, mediaSubtitle);
        player.setMediaItem(item, Math.max(0L, player.getCurrentPosition()));
        player.prepare();
        player.play();
        return true;
    }

    /**
     * Buffers sized for a home-network file instead of ExoPlayer's phone-streaming defaults.
     *
     * The defaults start playing after 2.5 seconds of data and resume after 5, which a
     * 30-60 Mbit/s rip on Wi-Fi drains faster than it fills: the picture stutters in and out.
     * A bigger forward buffer rides out the dips, and the byte cap is raised so a high bitrate
     * does not hit the default size limit before it reaches the time target.
     */
    private DefaultLoadControl roomyBuffers() {
        return new DefaultLoadControl.Builder()
            .setBufferDurationsMs(30_000, 90_000, 2_500, 6_000)
            .setTargetBufferBytes(160 * 1024 * 1024)
            .setPrioritizeTimeOverSizeThresholds(true)
            .build();
    }

    /**
     * Whether Dolby Digital should be decoded here rather than passed to the television.
     *
     * Passing it through is what a soundbar or receiver wants, but on some televisions the audio
     * hardware stops keeping time after a seek and the picture freezes behind it. Decoding it on the
     * device avoids that, and only when the device has a Dolby Digital decoder to do it with: a set
     * without one keeps passthrough, because the alternative is no sound. Passthrough can be asked for
     * again with the "passthrough" flag in the player's preferences.
     */
    private boolean decodesSurroundItself(Context context) {
        try {
            if (context.getSharedPreferences("tuvo_player", Context.MODE_PRIVATE).getBoolean("passthrough", false)) return false;
            MediaCodecList codecs = new MediaCodecList(MediaCodecList.REGULAR_CODECS);
            for (MediaCodecInfo codec : codecs.getCodecInfos()) {
                if (codec.isEncoder()) continue;
                for (String type : codec.getSupportedTypes()) {
                    if ("audio/ac3".equalsIgnoreCase(type)) return true;
                }
            }
        } catch (Throwable error) {
            Log.w(TAG, "Could not read the device's audio decoders", error);
        }
        return false;
    }

    private MediaCodecSelector safeDecoders() {
        return (mimeType, requiresSecureDecoder, requiresTunnelingDecoder) -> {
            List<androidx.media3.exoplayer.mediacodec.MediaCodecInfo> infos = MediaCodecSelector.DEFAULT.getDecoderInfos(
                mimeType,
                requiresSecureDecoder,
                requiresTunnelingDecoder
            );
            if (!MimeTypes.VIDEO_DOLBY_VISION.equals(mimeType)) return infos;
            List<androidx.media3.exoplayer.mediacodec.MediaCodecInfo> safe = new ArrayList<>();
            for (androidx.media3.exoplayer.mediacodec.MediaCodecInfo info : infos) {
                String name = info.name.toLowerCase(Locale.US);
                if (name.contains("dolby")) continue;
                safe.add(info);
            }
            return safe;
        };
    }

    private TrackSelectionParameters calmTracks(TrackSelectionParameters current) {
        return current.buildUpon()
            .setAudioOffloadPreferences(
                new TrackSelectionParameters.AudioOffloadPreferences.Builder()
                    .setAudioOffloadMode(TrackSelectionParameters.AudioOffloadPreferences.AUDIO_OFFLOAD_MODE_DISABLED)
                    .build()
            )
            .build();
    }

    private void publish(String error) {
        try {
            if (player == null && error == null) return;
            boolean hasPlayer = player != null;
            JSObject data = new JSObject();
            long position = hasPlayer ? Math.max(0L, player.getCurrentPosition()) : 0;
            long duration = hasPlayer ? player.getDuration() : 0;
            int state = hasPlayer ? player.getPlaybackState() : Player.STATE_IDLE;
            data.put("seconds", position / 1000.0);
            data.put("duration", duration > 0 ? duration / 1000.0 : 0);
            data.put("paused", PlayerState.paused(hasPlayer, hasPlayer && player.getPlayWhenReady(), state));
            data.put("buffering", PlayerState.buffering(hasPlayer, state));
            data.put("ended", PlayerState.ended(hasPlayer, state));
            data.put("rendered", revealed);
            data.put("session", session);
            data.put("index", hasPlayer ? player.getCurrentMediaItemIndex() : 0);
            data.put("queueLength", hasPlayer ? player.getMediaItemCount() : 0);
            MediaItem current = hasPlayer ? player.getCurrentMediaItem() : null;
            data.put("mediaId", current == null ? "" : current.mediaId);
            if (error != null) data.put("error", error);
            notifyListeners("state", data);
        } catch (RuntimeException failure) {
            Log.w(TAG, "Could not report playback.", failure);
        }
    }

    private void applyAspect() {
        if (view == null) return;
        view.setResizeMode(PlayerAspect.resizeMode(aspectMode));
        // Zoom: a 4:3 show inside a widescreen stream has its black side bars baked into the video,
        // so no resize mode can remove them. Enlarge the video surface alone (subtitles stay put).
        View surface = view.getVideoSurfaceView();
        if (surface != null) {
            float zoom = PlayerAspect.zoomScale(aspectMode);
            surface.setScaleX(zoom);
            surface.setScaleY(zoom);
        }
    }

    private void applyCueStyle() {
        if (view == null) return;
        SubtitleView subs = view.getSubtitleView();
        if (subs == null) return;
        float sp = "large".equals(cueSize) ? 42f : "small".equals(cueSize) ? 18f : 28f;
        subs.setApplyEmbeddedFontSizes(false);
        subs.setFixedTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        float fraction = Math.max(0f, Math.min(0.4f, cueRaise / 100f));
        subs.setBottomPaddingFraction(fraction);
    }

    private List<MediaItem.SubtitleConfiguration> sidecar(String url) {
        List<MediaItem.SubtitleConfiguration> list = new ArrayList<>();
        list.add(new MediaItem.SubtitleConfiguration.Builder(android.net.Uri.parse(url))
            .setMimeType(MimeTypes.TEXT_VTT)
            .setSelectionFlags(C.SELECTION_FLAG_DEFAULT)
            .build());
        return list;
    }

    private void reveal() {
        if (revealed || view == null) return;
        revealed = true;
        if (Looper.myLooper() == Looper.getMainLooper()) applyReveal();
        else handler.post(this::applyReveal);
    }

    private void applyReveal() {
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView != null) webView.setBackgroundColor(Color.TRANSPARENT);
        publish(null);
    }

    private void releasePlayer() {
        if (player == null) return;
        player.removeListener(listener);
        player.release();
        player = null;
    }

    @Override
    protected void handleOnDestroy() {
        teardown(getActivity());
    }

    /**
     * The activity is no longer on screen: the television's own Home button, the system settings,
     * anything that takes the picture away.
     *
     * Nothing else pauses playback for us - this player is not tied to a media session and takes
     * no audio focus - so without this the sound carries on over whatever the viewer moved to. The
     * media item and its position are left exactly as they are, so coming back shows the frame the
     * viewer left, paused, and one press of OK carries on from there. It is not resumed on the way
     * back: the viewer chose to leave, and a screen that starts talking by itself is worse than
     * one that waits to be asked.
     */
    @Override
    protected void handleOnPause() {
        if (player == null) return;
        player.pause();
        publish(null);
    }

    private void teardown(Activity activity) {
        handler.removeCallbacks(tick);
        ticking = false;
        revealed = false;
        releasePlayer();
        mediaUrl = "";
        if (view != null) {
            view.setPlayer(null);
            view.setVisibility(View.GONE);
        }
        WebView webView = getBridge() == null ? null : getBridge().getWebView();
        if (webView != null) webView.setBackgroundColor(Color.parseColor("#09090b"));
        if (activity != null) activity.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }
}
