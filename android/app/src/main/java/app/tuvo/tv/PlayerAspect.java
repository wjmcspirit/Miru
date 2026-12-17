package app.tuvo.tv;

import androidx.media3.ui.AspectRatioFrameLayout;

/**
 * How a named picture fit maps to Media3's own resize modes.
 *
 * Fit and Auto keep the picture's shape. Fill keeps its shape too, but zooms until the screen is
 * covered; the sides or top are cropped. 16:9 stretches the picture to the screen's 16:9 box, which
 * is what a 4:3 source needs when the viewer asks for a 16:9 picture. Original is a browser-only
 * choice: the native surface is a full-screen view with no intrinsic pixel size to sit at, so it
 * falls back to Fit rather than pretending to show unscaled pixels.
 *
 * The mapping lives here so the television build's behaviour can be read and checked without an
 * Android device. Nothing here touches the framework beyond the constants Media3 compiles.
 */
public final class PlayerAspect {
    private PlayerAspect() {}

    /** Zoom enlarges a pillarboxed 4:3 picture inside a 16:9 frame until the side bars are gone. */
    public static float zoomScale(String mode) {
        return "zoom".equals(mode) ? 4f / 3f : 1f;
    }

    public static int resizeMode(String mode) {
        if ("fill".equals(mode)) return AspectRatioFrameLayout.RESIZE_MODE_ZOOM;
        if ("16:9".equals(mode)) return AspectRatioFrameLayout.RESIZE_MODE_FILL;
        return AspectRatioFrameLayout.RESIZE_MODE_FIT;
    }
}
