package app.agentapproval.phone;

import android.annotation.SuppressLint;
import android.content.Context;
import android.graphics.ImageFormat;
import android.graphics.SurfaceTexture;
import android.hardware.camera2.CameraAccessException;
import android.hardware.camera2.CameraCaptureSession;
import android.hardware.camera2.CameraCharacteristics;
import android.hardware.camera2.CameraDevice;
import android.hardware.camera2.CameraManager;
import android.hardware.camera2.CaptureRequest;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.util.Size;
import android.view.Surface;
import android.view.TextureView;
import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;
import java.nio.ByteBuffer;
import java.util.Arrays;

/** A camera preview that reads QR codes. The picture never leaves the phone. */
@SuppressLint({"ViewConstructor", "MissingPermission"})
final class ScanView extends TextureView implements TextureView.SurfaceTextureListener {
    interface Found { void text(String s); }

    private final Found found;
    private final Runnable failed;
    private HandlerThread thread;
    private Handler work;
    private CameraDevice camera;
    private ImageReader reader;
    private Size size = new Size(640, 480);
    private volatile boolean closed;

    ScanView(Context c, Found found, Runnable failed) {
        super(c);
        this.found = found;
        this.failed = failed;
        setSurfaceTextureListener(this);
    }

    @Override protected void onMeasure(int w, int h) { // portrait, 3 by 4
        int width = MeasureSpec.getSize(w);
        setMeasuredDimension(width, width * 4 / 3);
    }

    @Override public void onSurfaceTextureAvailable(SurfaceTexture t, int w, int h) {
        closed = false;
        thread = new HandlerThread("scan");
        thread.start();
        work = new Handler(thread.getLooper());
        CameraManager cm = getContext().getSystemService(CameraManager.class);
        try {
            String back = null;
            for (String id : cm.getCameraIdList()) {
                Integer f = cm.getCameraCharacteristics(id).get(CameraCharacteristics.LENS_FACING);
                if (back == null || (f != null && f == CameraCharacteristics.LENS_FACING_BACK)) { back = id; if (f != null && f == CameraCharacteristics.LENS_FACING_BACK) break; }
            }
            if (back == null) { fail(); return; }
            CameraCharacteristics k = cm.getCameraCharacteristics(back);
            for (Size s : k.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP).getOutputSizes(ImageFormat.YUV_420_888))
                if (s.getWidth() * 3 == s.getHeight() * 4 && s.getWidth() <= 1600 && s.getWidth() > size.getWidth()) size = s;
            t.setDefaultBufferSize(size.getWidth(), size.getHeight());
            Surface preview = new Surface(t);
            reader = ImageReader.newInstance(size.getWidth(), size.getHeight(), ImageFormat.YUV_420_888, 2);
            reader.setOnImageAvailableListener(this::look, work);
            cm.openCamera(back, new CameraDevice.StateCallback() {
                @Override public void onOpened(CameraDevice d) {
                    if (closed) { d.close(); return; }
                    camera = d;
                    try {
                        CaptureRequest.Builder b = d.createCaptureRequest(CameraDevice.TEMPLATE_PREVIEW);
                        b.addTarget(preview);
                        b.addTarget(reader.getSurface());
                        b.set(CaptureRequest.CONTROL_AF_MODE, CaptureRequest.CONTROL_AF_MODE_CONTINUOUS_PICTURE);
                        d.createCaptureSession(Arrays.asList(preview, reader.getSurface()), new CameraCaptureSession.StateCallback() {
                            @Override public void onConfigured(CameraCaptureSession s) {
                                try { if (!closed) s.setRepeatingRequest(b.build(), null, work); } catch (CameraAccessException | IllegalStateException e) { fail(); }
                            }
                            @Override public void onConfigureFailed(CameraCaptureSession s) { fail(); }
                        }, work);
                    } catch (CameraAccessException | IllegalStateException e) { fail(); }
                }
                @Override public void onDisconnected(CameraDevice d) { d.close(); fail(); }
                @Override public void onError(CameraDevice d, int e) { d.close(); fail(); }
            }, work);
        } catch (CameraAccessException | RuntimeException e) { fail(); }
    }

    private void fail() { if (!closed) post(failed); }

    private void look(ImageReader r) {
        try (Image i = r.acquireLatestImage()) {
            if (i == null || closed) return;
            Image.Plane y = i.getPlanes()[0];
            ByteBuffer b = y.getBuffer();
            int stride = y.getRowStride(), h = i.getHeight();
            byte[] data = new byte[stride * h];
            b.get(data, 0, Math.min(b.remaining(), data.length));
            String text = new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(new PlanarYUVLuminanceSource(data, stride, h, 0, 0, i.getWidth(), h, false)))).getText();
            post(() -> { if (!closed) found.text(text); });
        } catch (ReaderException | IllegalStateException e) { /* no code in this frame */ }
    }

    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture t) {
        closed = true;
        if (work != null) work.post(() -> {
            if (camera != null) camera.close();
            if (reader != null) reader.close();
            thread.quitSafely();
        });
        return true;
    }
    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture t, int w, int h) { }
    @Override public void onSurfaceTextureUpdated(SurfaceTexture t) { }
}
