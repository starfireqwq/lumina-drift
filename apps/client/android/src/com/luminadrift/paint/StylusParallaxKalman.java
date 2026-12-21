package com.luminadrift.paint;

import java.util.Locale;

/**
 * Pure-Java (JDK-only) stylus geometry & low-latency prediction math:
 * 1) Natural-orientation parallax correction (compensates glass stack height + tilt + display rotation)
 * 2) Barrel rotation (twist) normalization with wrap-around smoothing (0..360 deg)
 * 3) Open-source 2D constant-velocity Kalman filter stroke predictor with corner overshoot guard
 */
final class StylusParallaxKalman {
    static final class Point2F {
        final float x;
        final float y;

        Point2F(float x, float y) {
            this.x = x;
            this.y = y;
        }
    }

    /** Display surface rotation constants matching android.view.Surface.ROTATION_*. */
    static final int ROTATION_0 = 0;
    static final int ROTATION_90 = 1;
    static final int ROTATION_180 = 2;
    static final int ROTATION_270 = 3;

    /**
     * Compute parallax offset (in pixels) caused by viewing a tilted stylus tip through display glass
     * of thickness {@code glassOffsetMm}. Adding the returned delta to the raw touch coordinate aligns
     * the rendered ink directly beneath the physical nib across all 4 display orientations.
     */
    static Point2F computeParallaxOffset(
        float tiltRad,
        float orientationRad,
        int surfaceRotation,
        float xdpi,
        float ydpi,
        float glassOffsetMm
    ) {
        if (!Float.isFinite(tiltRad) || !Float.isFinite(orientationRad) || !Float.isFinite(glassOffsetMm)) {
            return new Point2F(0f, 0f);
        }
        float clampedGlass = Math.max(-4.0f, Math.min(4.0f, glassOffsetMm));
        if (Math.abs(clampedGlass) < 0.001f) return new Point2F(0f, 0f);
        float safeTilt = Math.max(0f, Math.min((float) (Math.PI * 0.44), tiltRad));
        if (safeTilt < 0.01f) return new Point2F(0f, 0f);

        float tanTilt = (float) Math.tan(safeTilt);
        float offsetMm = clampedGlass * tanTilt;
        // Android orientation=0 points toward -Y (top of natural display), clockwise positive
        float naturalDxMm = (float) Math.sin(orientationRad) * offsetMm;
        float naturalDyMm = (float) -Math.cos(orientationRad) * offsetMm;

        // Rotate natural-frame offset into current display orientation
        float rotDxMm;
        float rotDyMm;
        switch (surfaceRotation & 3) {
            case ROTATION_90:
                rotDxMm = -naturalDyMm;
                rotDyMm = naturalDxMm;
                break;
            case ROTATION_180:
                rotDxMm = -naturalDxMm;
                rotDyMm = -naturalDyMm;
                break;
            case ROTATION_270:
                rotDxMm = naturalDyMm;
                rotDyMm = -naturalDxMm;
                break;
            case ROTATION_0:
            default:
                rotDxMm = naturalDxMm;
                rotDyMm = naturalDyMm;
                break;
        }

        float pxPerMmX = (Float.isFinite(xdpi) && xdpi > 40f ? xdpi : 264f) / 25.4f;
        float pxPerMmY = (Float.isFinite(ydpi) && ydpi > 40f ? ydpi : 264f) / 25.4f;
        // Cap max correction to avoid wild jumps on defective tilt sensors
        float maxPx = 28f;
        float dx = Math.max(-maxPx, Math.min(maxPx, rotDxMm * pxPerMmX));
        float dy = Math.max(-maxPx, Math.min(maxPx, rotDyMm * pxPerMmY));
        return new Point2F(dx, dy);
    }

    /**
     * Normalize raw barrel rotation (radians, normalized [-1..1], or degrees) to [0, 360).
     */
    static float normalizeBarrelRotationDeg(float rawValue, boolean isRadians) {
        if (!Float.isFinite(rawValue)) return 0f;
        float deg = isRadians ? (float) Math.toDegrees(rawValue) : rawValue;
        float mod = deg % 360f;
        return mod < 0f ? mod + 360f : mod;
    }

    /** Shortest-arc angular smoothing across the 0/360 boundary. */
    static float smoothBarrelRotationDeg(float prevDeg, float nextDeg, float alpha) {
        float a = Math.max(0.05f, Math.min(1f, alpha));
        float diff = ((nextDeg - prevDeg + 540f) % 360f) - 180f;
        float out = (prevDeg + diff * a) % 360f;
        return out < 0f ? out + 360f : out;
    }

    /**
     * Lightweight 2D constant-velocity Kalman filter for low-latency stylus ink prediction.
     * Predicts ahead by {@code horizonMs} (typically 12-20ms) while damping sharp corners
     * so predicted ink never shoots past sudden direction changes.
     */
    static final class KalmanPredictor {
        private boolean initialized;
        private int sampleCount;
        private float x;
        private float y;
        private float vx;
        private float vy;
        private float pPos = 4f;
        private float pVel = 4000f;
        private long lastTimeMs;
        private float lastDirX;
        private float lastDirY;

        private final float processNoise;
        private final float measurementNoise;
        private final float maxLeadPx;

        KalmanPredictor() {
            this(1.2f, 0.45f, 36f);
        }

        KalmanPredictor(float processNoise, float measurementNoise, float maxLeadPx) {
            this.processNoise = processNoise;
            this.measurementNoise = measurementNoise;
            this.maxLeadPx = maxLeadPx;
        }

        void reset() {
            initialized = false;
            sampleCount = 0;
            x = y = vx = vy = 0f;
            pPos = 4f;
            pVel = 4000f;
            lastTimeMs = 0L;
            lastDirX = lastDirY = 0f;
        }

        Point2F updateAndPredict(float measX, float measY, long timeMs, float horizonMs) {
            if (!Float.isFinite(measX) || !Float.isFinite(measY)) {
                return new Point2F(x, y);
            }
            if (!initialized) {
                x = measX;
                y = measY;
                vx = 0f;
                vy = 0f;
                pPos = 4f;
                pVel = 4000f;
                lastTimeMs = timeMs;
                sampleCount = 1;
                initialized = true;
                return new Point2F(x, y);
            }

            float dt = Math.max(0.002f, Math.min(0.1f, (timeMs - lastTimeMs) / 1000f));
            lastTimeMs = timeMs;
            sampleCount++;

            // Seed initial velocity cleanly on the 2nd sample so fast flicks lead without startup lag
            if (sampleCount == 2) {
                vx = (measX - x) / dt;
                vy = (measY - y) / dt;
                x = measX;
                y = measY;
                float speed = (float) Math.hypot(vx, vy);
                if (speed > 20f) {
                    lastDirX = vx / speed;
                    lastDirY = vy / speed;
                }
            } else {
                // 1. Predict step (constant-velocity state transition)
                float predX = x + vx * dt;
                float predY = y + vy * dt;
                float predPPos = pPos + dt * dt * pVel + processNoise;
                float predPVel = pVel + processNoise * 1600f;

                // 2. Measurement update (alpha-beta Kalman gain)
                float innX = measX - predX;
                float innY = measY - predY;
                float denom = predPPos + measurementNoise;
                float kPos = predPPos / denom;
                float kVel = Math.min(0.85f / dt, (predPVel * dt) / denom);

                float prevVx = vx;
                float prevVy = vy;
                x = predX + kPos * innX;
                y = predY + kPos * innY;
                vx = vx + kVel * innX;
                vy = vy + kVel * innY;

                pPos = (1f - kPos) * predPPos;
                pVel = Math.max(20f, (1f - Math.min(0.85f, kVel * dt)) * predPVel);

                // Clamp velocity if stroke makes a sharp corner
                float speed = (float) Math.hypot(vx, vy);
                if (speed > 20f) {
                    float dirX = vx / speed;
                    float dirY = vy / speed;
                    if (lastDirX != 0f || lastDirY != 0f) {
                        float alignment = dirX * lastDirX + dirY * lastDirY;
                        if (alignment < 0.7f) {
                            float damp = Math.max(0.15f, (alignment + 1f) * 0.5f);
                            vx = prevVx * 0.2f + vx * 0.8f * damp;
                            vy = prevVy * 0.2f + vy * 0.8f * damp;
                        }
                    }
                    lastDirX = dirX;
                    lastDirY = dirY;
                }
            }

            float leadSec = Math.max(0f, Math.min(0.04f, horizonMs / 1000f));
            float leadX = vx * leadSec;
            float leadY = vy * leadSec;
            float leadDist = (float) Math.hypot(leadX, leadY);
            if (leadDist > maxLeadPx && leadDist > 1e-4f) {
                float scale = maxLeadPx / leadDist;
                leadX *= scale;
                leadY *= scale;
            }
            return new Point2F(x + leadX, y + leadY);
        }

        float velocityX() { return vx; }
        float velocityY() { return vy; }

        String debugSummary() {
            return String.format(Locale.ROOT, "{\"x\":%.2f,\"y\":%.2f,\"vx\":%.1f,\"vy\":%.1f}", x, y, vx, vy);
        }
    }
}
