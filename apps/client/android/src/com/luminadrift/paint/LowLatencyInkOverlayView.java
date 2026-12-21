package com.luminadrift.paint;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.view.MotionEvent;
import android.view.View;

/**
 * Open-source Kalman-predicted low-latency front ink overlay view.
 *
 * Sits transparently above {@link LuminaWebView} (non-touch-intercepting) and draws only the
 * short 14-18ms Kalman-predicted leading segment while a stylus stroke is actively moving,
 * clearing cleanly as soon as the WebView stroke catches up or the stylus lifts.
 */
final class LowLatencyInkOverlayView extends View {
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path segmentPath = new Path();
    private final StylusParallaxKalman.KalmanPredictor predictor = new StylusParallaxKalman.KalmanPredictor();
    private volatile boolean enabled = true;
    private volatile float horizonMs = 16f;
    private boolean activeSegment;
    private float anchorX;
    private float anchorY;
    private float predictedX;
    private float predictedY;

    LowLatencyInkOverlayView(Context context) {
        super(context);
        setWillNotDraw(false);
        setClickable(false);
        setFocusable(false);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeJoin(Paint.Join.ROUND);
        paint.setColor(0x88111111);
        paint.setStrokeWidth(6f);
    }

    void setPredictionEnabled(boolean enabled) {
        this.enabled = enabled;
        if (!enabled) clearPrediction();
    }

    boolean isPredictionEnabled() {
        return enabled;
    }

    void setHorizonMs(float ms) {
        this.horizonMs = Math.max(0f, Math.min(32f, ms));
    }

    void setInkStyle(int argbColor, float strokeWidthPx) {
        paint.setColor((argbColor & 0x00FFFFFF) | 0x88000000);
        paint.setStrokeWidth(Math.max(1.5f, Math.min(96f, strokeWidthPx)));
    }

    void onStylusSample(int actionMasked, float x, float y, long eventTimeMs) {
        if (!enabled || horizonMs <= 0.5f) return;
        if (actionMasked == MotionEvent.ACTION_DOWN) {
            predictor.reset();
            predictor.updateAndPredict(x, y, eventTimeMs, horizonMs);
            activeSegment = false;
            invalidate();
            return;
        }
        if (actionMasked == MotionEvent.ACTION_MOVE) {
            StylusParallaxKalman.Point2F pred = predictor.updateAndPredict(x, y, eventTimeMs, horizonMs);
            anchorX = x;
            anchorY = y;
            predictedX = pred.x;
            predictedY = pred.y;
            activeSegment = Math.hypot(predictedX - anchorX, predictedY - anchorY) > 1.2f;
            invalidate();
            return;
        }
        if (actionMasked == MotionEvent.ACTION_UP || actionMasked == MotionEvent.ACTION_CANCEL) {
            clearPrediction();
        }
    }

    void clearPrediction() {
        predictor.reset();
        if (activeSegment) {
            activeSegment = false;
            invalidate();
        }
    }

    @Override protected void onDraw(Canvas canvas) {
        if (!activeSegment || !enabled) return;
        segmentPath.rewind();
        segmentPath.moveTo(anchorX, anchorY);
        segmentPath.lineTo(predictedX, predictedY);
        canvas.drawPath(segmentPath, paint);
    }
}
