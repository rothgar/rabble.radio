package radio.rabble.android.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * What the mark last answered — the signal-arc motion vocabulary (the
 * design on rabble.radio#352, applied to Android/iOS by #403, corrected on
 * #438 so a mark at rest never shows the bare dot): [Out] and [In] spring
 * the arcs out once, [Reverse] settles them back, [Quiet] is the unanswered
 * rest state before any of the three moments has happened. All four rest at
 * the full mark — the dot is only ever a mid-animation moment.
 */
enum class SignalMoment { Quiet, Out, In, Reverse }

/** Durations, stagger and easing from the accepted design on rabble.radio#352; one keyframe shape, three uses. */
internal object SignalMotionSpec {
    const val OUT_DURATION_MS = 520
    const val OUT_INNER_DELAY_MS = 0
    const val OUT_OUTER_DELAY_MS = 90
    val OUT_EASING = CubicBezierEasing(0.34f, 1.8f, 0.64f, 1f)

    const val IN_DURATION_MS = 420
    const val IN_OUTER_DELAY_MS = 0
    const val IN_INNER_DELAY_MS = 80
    val IN_EASING = CubicBezierEasing(0.2f, 0.8f, 0.3f, 1f)

    const val REVERSE_DURATION_MS = 240
    val REVERSE_EASING = CubicBezierEasing(0.42f, 0f, 1f, 1f)

    /** Pause between repeats of the connecting-state loop; tuning, not part of the design's spec. */
    const val CONNECTING_GAP_MS = 150
}

/** The inner and outer arc's current animated progress: 0 is the bare dot, 1 is fully sprung out. */
internal data class SignalArcProgress(val inner: Float, val outer: Float)

/**
 * The arc's drawing scale for a given spring progress: never negative, but free to overshoot past
 * 1 — that overshoot is the spring in [SignalMotionSpec.OUT_EASING].
 */
internal fun signalArcScale(progress: Float): Float = progress.coerceAtLeast(0f)

/**
 * The arc's paint alpha for a given spring progress. The scale is free to overshoot past 1, but
 * alpha has to clamp or a frame would try to paint beyond full strength.
 */
internal fun signalArcAlpha(progress: Float): Float = progress.coerceIn(0f, 1f)

/**
 * The arc progress the mark settles at for [moment] — always the full mark
 * (1), never the bare dot (0): a bare dot is only ever a frame inside an
 * animation in progress, not where one comes to rest (#438).
 */
internal fun signalArcRestingTarget(moment: SignalMoment): Float = 1f

/**
 * Derives the mark's moment from a persistent on/off state (the on-air
 * toggle, "on stage", …): [SignalMoment.Out] while [active], [SignalMoment.Reverse]
 * on the transition to false, [SignalMoment.Quiet] before it has ever been true.
 */
@Composable
internal fun rememberSignalMoment(active: Boolean): SignalMoment {
    var wasActive by remember { mutableStateOf(active) }
    val moment = remember(active) {
        if (active) SignalMoment.Out else if (wasActive) SignalMoment.Reverse else SignalMoment.Quiet
    }
    LaunchedEffect(active) { wasActive = active }
    return moment
}

/** A plain mutable box `remember` can hold across recompositions without becoming observable state — writing it must never itself trigger a recomposition. */
private class Ref<T>(var value: T)

/**
 * Drives the inner/outer arc progress for [moment], or loops [SignalMoment.In] while [connecting]
 * (the one allowed repeat, because it is a loading state that ends). Respects
 * [isReduceMotionEnabled]: progress snaps straight to its resting value, never animated. Shared by
 * [SignalMark] (a button icon) and [AnimatedMonogram] (the header logo) so both draw from the same
 * motion, just different geometry.
 */
@Composable
internal fun rememberSignalArcProgress(moment: SignalMoment, connecting: Boolean = false): SignalArcProgress {
    val reduceMotion = isReduceMotionEnabled()
    val restingTarget = signalArcRestingTarget(moment)
    val inner = remember { Animatable(restingTarget) }
    val outer = remember { Animatable(restingTarget) }
    val lastMoment = remember { Ref(moment) }

    LaunchedEffect(moment, connecting, reduceMotion) {
        // A real Out/In transition still springs from the dot (#352's "you are
        // transmitting"/"you are tuned in" motion) even though the mark now rests at
        // the full mark in between (#438) — only a moment actually changing into Out/In
        // counts; mounting straight into one (already live on page load) must not replay it.
        val enteringSpring = moment != lastMoment.value && (moment == SignalMoment.Out || moment == SignalMoment.In)
        lastMoment.value = moment
        if (reduceMotion) {
            inner.snapTo(restingTarget)
            outer.snapTo(restingTarget)
            return@LaunchedEffect
        }
        if (connecting) {
            while (true) {
                inner.snapTo(0f)
                outer.snapTo(0f)
                launch {
                    outer.animateTo(1f, tween(SignalMotionSpec.IN_DURATION_MS, SignalMotionSpec.IN_OUTER_DELAY_MS, SignalMotionSpec.IN_EASING))
                }
                inner.animateTo(1f, tween(SignalMotionSpec.IN_DURATION_MS, SignalMotionSpec.IN_INNER_DELAY_MS, SignalMotionSpec.IN_EASING))
                delay(SignalMotionSpec.CONNECTING_GAP_MS.toLong())
            }
        }
        if (enteringSpring) {
            inner.snapTo(0f)
            outer.snapTo(0f)
        }
        when (moment) {
            SignalMoment.Out -> {
                launch {
                    outer.animateTo(1f, tween(SignalMotionSpec.OUT_DURATION_MS, SignalMotionSpec.OUT_OUTER_DELAY_MS, SignalMotionSpec.OUT_EASING))
                }
                inner.animateTo(1f, tween(SignalMotionSpec.OUT_DURATION_MS, SignalMotionSpec.OUT_INNER_DELAY_MS, SignalMotionSpec.OUT_EASING))
            }
            SignalMoment.In -> {
                launch {
                    inner.animateTo(1f, tween(SignalMotionSpec.IN_DURATION_MS, SignalMotionSpec.IN_INNER_DELAY_MS, SignalMotionSpec.IN_EASING))
                }
                outer.animateTo(1f, tween(SignalMotionSpec.IN_DURATION_MS, SignalMotionSpec.IN_OUTER_DELAY_MS, SignalMotionSpec.IN_EASING))
            }
            SignalMoment.Reverse -> {
                launch {
                    outer.animateTo(restingTarget, tween(SignalMotionSpec.REVERSE_DURATION_MS, 0, SignalMotionSpec.REVERSE_EASING))
                }
                inner.animateTo(restingTarget, tween(SignalMotionSpec.REVERSE_DURATION_MS, 0, SignalMotionSpec.REVERSE_EASING))
            }
            SignalMoment.Quiet -> {
                inner.snapTo(restingTarget)
                outer.snapTo(restingTarget)
            }
        }
    }

    return SignalArcProgress(inner = inner.value, outer = outer.value)
}

/** Draws the two wave arcs at [progress], transform-origin at the dot, scaled and faded only — never the letter. */
private fun DrawScope.drawSignalArcs(tint: Color, progress: SignalArcProgress) {
    val innerScale = signalArcScale(progress.inner)
    scale(innerScale, innerScale, pivot = MONOGRAM_WAVE_DOT_CENTER) {
        drawPath(
            monogramWaves[0],
            color = tint,
            alpha = signalArcAlpha(progress.inner),
            style = Stroke(width = MONOGRAM_WAVE_STROKE_WIDTH, cap = StrokeCap.Round),
        )
    }
    val outerScale = signalArcScale(progress.outer)
    scale(outerScale, outerScale, pivot = MONOGRAM_WAVE_DOT_CENTER) {
        drawPath(
            monogramWaves[1],
            color = tint,
            alpha = signalArcAlpha(progress.outer),
            style = Stroke(width = MONOGRAM_WAVE_STROKE_WIDTH, cap = StrokeCap.Round),
        )
    }
}

/**
 * The monogram's dot and wave arcs, without the letter, framed on their own
 * bounding box instead of the full 1024 letter canvas — same brand geometry
 * as [MONOGRAM_WAVE_ARCS], just cropped. The crop is the dot plus both arcs'
 * exact stroked bounding box at rest (including the round caps); the
 * signal-out spring's overshoot past full scale extends briefly beyond this
 * frame, same as iOS's.
 */
private val SIGNAL_MARK_CROP_ORIGIN = Offset(357.34f, 146.52f)
private const val SIGNAL_MARK_CROP_SIZE = 494.81f

/**
 * The signal mark: a button icon that plays the signal-arc motion
 * vocabulary once per [moment] change — "I felt that" is the button's own
 * press state; this is "you are transmitting" / "you are tuned in".
 */
@Composable
fun SignalMark(
    moment: SignalMoment,
    modifier: Modifier = Modifier,
    size: Dp = 20.dp,
    tint: Color = LocalContentColor.current,
) {
    val progress = rememberSignalArcProgress(moment)
    Canvas(modifier.size(size)) {
        val scaleFactor = this.size.width / SIGNAL_MARK_CROP_SIZE
        translate(left = -SIGNAL_MARK_CROP_ORIGIN.x * scaleFactor, top = -SIGNAL_MARK_CROP_ORIGIN.y * scaleFactor) {
            scale(scaleFactor, scaleFactor, pivot = Offset.Zero) {
                drawCircle(tint, radius = MONOGRAM_WAVE_DOT_RADIUS, center = MONOGRAM_WAVE_DOT_CENTER)
                drawSignalArcs(tint, progress)
            }
        }
    }
}

/**
 * The header logo: [Monogram]'s own letter, dot and arcs, with the arcs
 * alone carrying the signal-arc motion — [moment] echoes the on-air/join
 * action once, alongside the button's own mark; [connecting] loops
 * [SignalMoment.In] while a room is connecting, the one allowed repeat
 * because it is a loading state that ends.
 */
@Composable
fun AnimatedMonogram(
    moment: SignalMoment,
    connecting: Boolean = false,
    modifier: Modifier = Modifier,
    size: Dp = 36.dp,
    letter: Color = RabbleColors.Ink,
    wave: Color = RabbleColors.Accent,
) {
    val progress = rememberSignalArcProgress(moment, connecting)
    Canvas(modifier.size(size)) {
        scale(this.size.width / 1024f, this.size.width / 1024f, pivot = Offset.Zero) {
            drawPath(monogramLetter, color = letter)
            drawCircle(wave, radius = MONOGRAM_WAVE_DOT_RADIUS, center = MONOGRAM_WAVE_DOT_CENTER)
            drawSignalArcs(wave, progress)
        }
    }
}
