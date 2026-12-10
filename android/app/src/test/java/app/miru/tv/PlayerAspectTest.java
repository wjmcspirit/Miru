package app.miru.tv;

import static org.junit.Assert.assertEquals;

import androidx.media3.ui.AspectRatioFrameLayout;
import org.junit.Test;

public class PlayerAspectTest {
    @Test
    public void autoKeepsTheWholePictureVisible() {
        assertEquals(AspectRatioFrameLayout.RESIZE_MODE_FIT, PlayerAspect.resizeMode("auto"));
    }

    @Test
    public void fitKeepsTheWholePictureVisible() {
        assertEquals(AspectRatioFrameLayout.RESIZE_MODE_FIT, PlayerAspect.resizeMode("fit"));
    }

    @Test
    public void fillCoversTheScreenWithoutStretching() {
        assertEquals(AspectRatioFrameLayout.RESIZE_MODE_ZOOM, PlayerAspect.resizeMode("fill"));
    }

    @Test
    public void sixteenByNineStretchesToTheScreen() {
        assertEquals(AspectRatioFrameLayout.RESIZE_MODE_FILL, PlayerAspect.resizeMode("16:9"));
    }

    @Test
    public void originalFallsBackToFitOnTheTelevision() {
        assertEquals(AspectRatioFrameLayout.RESIZE_MODE_FIT, PlayerAspect.resizeMode("original"));
    }

    @Test
    public void anUnknownModeFallsBackToFit() {
        assertEquals(AspectRatioFrameLayout.RESIZE_MODE_FIT, PlayerAspect.resizeMode(""));
    }
}
