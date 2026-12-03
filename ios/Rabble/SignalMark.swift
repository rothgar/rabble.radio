import SwiftUI

/// What the mark last answered — the signal-arc motion vocabulary (the
/// design on rabble.radio#352, applied to Android/iOS by #403, corrected on
/// #438 so a mark at rest never shows the bare dot). Mirrors Android's
/// `SignalMoment` (`ui/SignalMark.kt`); `.join` is the design's "signal-in"
/// (`in` is a Swift keyword). All four rest at the full mark — the dot is
/// only ever a mid-animation moment.
enum SignalMoment: Equatable {
    case quiet, out, join, reverse
}

/// The arc progress the mark settles at for `moment` — always the full mark
/// (1), never the bare dot (0): a bare dot is only ever a frame inside an
/// animation in progress, not where one comes to rest (#438).
func signalArcRestingTarget(_ moment: SignalMoment) -> CGFloat { 1 }

/// Durations, stagger and easing from the accepted design on rabble.radio#352; one keyframe shape, three uses.
enum SignalMotionSpec {
    static let outDuration: Double = 0.52
    static let outInnerDelay: Double = 0
    static let outOuterDelay: Double = 0.09
    static let outEasing = Animation.timingCurve(0.34, 1.8, 0.64, 1, duration: outDuration)

    static let inDuration: Double = 0.42
    static let inOuterDelay: Double = 0
    static let inInnerDelay: Double = 0.08
    static let inEasing = Animation.timingCurve(0.2, 0.8, 0.3, 1, duration: inDuration)

    static let reverseDuration: Double = 0.24
    static let reverseEasing = Animation.timingCurve(0.42, 0, 1, 1, duration: reverseDuration)

    /// Pause between repeats of the connecting-state loop; tuning, not part of the design's spec.
    /// Mirrors Android's `SignalMotionSpec.CONNECTING_GAP_MS`.
    static let connectingGap: Double = 0.15
}

/// The arc's drawing scale for a given spring progress: never negative, but free to overshoot past
/// 1 — that overshoot is the spring in `SignalMotionSpec.outEasing`.
func signalArcScale(_ progress: CGFloat) -> CGFloat { max(progress, 0) }

/// The arc's paint alpha for a given spring progress. The scale is free to overshoot past 1, but
/// alpha has to clamp or a frame would try to paint beyond full strength.
func signalArcAlpha(_ progress: CGFloat) -> Double { Double(min(max(progress, 0), 1)) }

/// Sets `inner`/`outer` toward the arc progress for `moment` via `withAnimation`, or snaps straight
/// there under `reduceMotion`. The connecting-state loop is handled separately (`.task` in
/// `AnimatedMonogram`), since it needs an explicit repeat-with-gap, not a single tween.
///
/// `previousMoment` is what the mark last answered, for `.out`/`.join`'s own one-shot spring: a real
/// transition into one of those still starts from the dot (#352's "you are transmitting"/"you are
/// tuned in") even though the mark now rests at the full mark in between (#438) — only a moment
/// actually changing into `.out`/`.join` counts; mounting straight into one (already live on page
/// load) must not replay it, so callers pass the same value for both on that first call.
@MainActor
func updateSignalAnimation(
    moment: SignalMoment,
    previousMoment: SignalMoment,
    reduceMotion: Bool,
    inner: Binding<CGFloat>,
    outer: Binding<CGFloat>
) {
    let restingTarget = signalArcRestingTarget(moment)
    if reduceMotion {
        inner.wrappedValue = restingTarget
        outer.wrappedValue = restingTarget
        return
    }
    if previousMoment != moment, moment == .out || moment == .join {
        // The snap to the dot and the spring back up to 1 have to land in separate
        // SwiftUI render passes, or the two writes to the same state in one synchronous
        // scope coalesce into a no-op against a rest value that's already 1 (#438's own
        // review) — dispatch the spring to the next run loop turn so the snapped-to-dot
        // value actually commits first.
        inner.wrappedValue = 0
        outer.wrappedValue = 0
        DispatchQueue.main.async {
            animateSignal(moment: moment, inner: inner, outer: outer)
        }
        return
    }
    animateSignal(moment: moment, inner: inner, outer: outer)
}

@MainActor
private func animateSignal(moment: SignalMoment, inner: Binding<CGFloat>, outer: Binding<CGFloat>) {
    let restingTarget = signalArcRestingTarget(moment)
    switch moment {
    case .out:
        withAnimation(SignalMotionSpec.outEasing.delay(SignalMotionSpec.outOuterDelay)) { outer.wrappedValue = 1 }
        withAnimation(SignalMotionSpec.outEasing.delay(SignalMotionSpec.outInnerDelay)) { inner.wrappedValue = 1 }
    case .join:
        withAnimation(SignalMotionSpec.inEasing.delay(SignalMotionSpec.inInnerDelay)) { inner.wrappedValue = 1 }
        withAnimation(SignalMotionSpec.inEasing.delay(SignalMotionSpec.inOuterDelay)) { outer.wrappedValue = 1 }
    case .reverse:
        withAnimation(SignalMotionSpec.reverseEasing) { outer.wrappedValue = restingTarget }
        withAnimation(SignalMotionSpec.reverseEasing) { inner.wrappedValue = restingTarget }
    case .quiet:
        inner.wrappedValue = restingTarget
        outer.wrappedValue = restingTarget
    }
}

/// Draws one wave arc at `progress`, transform-origin at the dot, scaled and faded only — never the letter.
func drawSignalArc(_ ctx: inout GraphicsContext, path: Path, progress: CGFloat, color: Color) {
    let scale = signalArcScale(progress)
    ctx.drawLayer { layer in
        layer.translateBy(x: Monogram.dotCenter.x, y: Monogram.dotCenter.y)
        layer.scaleBy(x: scale, y: scale)
        layer.translateBy(x: -Monogram.dotCenter.x, y: -Monogram.dotCenter.y)
        layer.stroke(path, with: .color(color.opacity(signalArcAlpha(progress))), style: StrokeStyle(lineWidth: Monogram.waveStrokeWidth, lineCap: .round))
    }
}

/// The signal mark: a button icon that plays the signal-arc motion
/// vocabulary once per `moment` change — "I felt that" is the button's own
/// press state; this is "you are transmitting" / "you are tuned in". The
/// crop keeps the dot and both arcs' exact brand geometry at rest, just framed
/// on their own bounding box instead of the full 1024 letter canvas — the
/// signal-out spring's overshoot past full scale extends briefly beyond this
/// frame, same as Android's.
///
/// `tint` has no default: every caller sits inside a filled `.borderedProminent`
/// button, so the mark has to match whatever colour that button's label uses on
/// its own fill, not a fixed brand colour (which would vanish into a same-hue fill).
struct SignalMark: View {
    var moment: SignalMoment
    var size: CGFloat = 20
    var tint: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var inner: CGFloat
    @State private var outer: CGFloat
    @State private var lastMoment: SignalMoment

    private static let cropOrigin = CGPoint(x: 357.34, y: 146.52)
    private static let cropSize: CGFloat = 494.81

    init(moment: SignalMoment, size: CGFloat = 20, tint: Color) {
        self.moment = moment
        self.size = size
        self.tint = tint
        let target = signalArcRestingTarget(moment)
        _inner = State(initialValue: target)
        _outer = State(initialValue: target)
        _lastMoment = State(initialValue: moment)
    }

    var body: some View {
        Canvas { ctx, bounds in
            let s = bounds.width / Self.cropSize
            ctx.translateBy(x: -Self.cropOrigin.x * s, y: -Self.cropOrigin.y * s)
            ctx.scaleBy(x: s, y: s)
            let dot = Path(ellipseIn: CGRect(
                x: Monogram.dotCenter.x - Monogram.dotRadius,
                y: Monogram.dotCenter.y - Monogram.dotRadius,
                width: Monogram.dotRadius * 2,
                height: Monogram.dotRadius * 2
            ))
            ctx.fill(dot, with: .color(tint))
            drawSignalArc(&ctx, path: Monogram.innerWave(), progress: inner, color: tint)
            drawSignalArc(&ctx, path: Monogram.outerWave(), progress: outer, color: tint)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        .onChange(of: moment, initial: true) { _, _ in
            updateSignalAnimation(moment: moment, previousMoment: lastMoment, reduceMotion: reduceMotion, inner: $inner, outer: $outer)
            lastMoment = moment
        }
        .onChange(of: reduceMotion) { _, _ in
            updateSignalAnimation(moment: moment, previousMoment: lastMoment, reduceMotion: reduceMotion, inner: $inner, outer: $outer)
            lastMoment = moment
        }
    }
}

/// A [SignalMark] whose moment is derived from a persistent on/off state (the
/// on-air toggle): `.out` while `active`, `.reverse` on the transition to
/// false, `.quiet` before it has ever been true. Mirrors Android's
/// `rememberSignalMoment` (`ui/SignalMark.kt`) — the history lives in one
/// `@State` here, updated exactly once per real transition, so a later
/// unrelated re-render can't recompute it back to `.quiet` mid-animation.
struct SignalActiveMark: View {
    var active: Bool
    var size: CGFloat = 20
    var tint: Color
    @State private var moment: SignalMoment

    init(active: Bool, size: CGFloat = 20, tint: Color) {
        self.active = active
        self.size = size
        self.tint = tint
        _moment = State(initialValue: active ? .out : .quiet)
    }

    var body: some View {
        SignalMark(moment: moment, size: size, tint: tint)
            .onChange(of: active) { _, isActive in
                moment = isActive ? .out : (moment == .out ? .reverse : .quiet)
            }
    }
}

/// The header logo: `Monogram`'s own letter, dot and arcs, with the arcs
/// alone carrying the signal-arc motion — `moment` echoes the on-air/join
/// action once, alongside the button's own mark; `connecting` loops
/// `.join` while a room is connecting, the one allowed repeat because it
/// is a loading state that ends.
struct AnimatedMonogram: View {
    var moment: SignalMoment
    var connecting: Bool = false
    var size: CGFloat = 36
    var letter: Color = RabbleColors.ink
    var wave: Color = RabbleColors.accent
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var inner: CGFloat
    @State private var outer: CGFloat
    @State private var lastMoment: SignalMoment

    /// What the connecting loop keys off: either changing restarts it (or stops it, under reduced motion).
    private struct ConnectingKey: Equatable { var connecting: Bool; var reduceMotion: Bool }

    init(moment: SignalMoment, connecting: Bool = false, size: CGFloat = 36, letter: Color = RabbleColors.ink, wave: Color = RabbleColors.accent) {
        self.moment = moment
        self.connecting = connecting
        self.size = size
        self.letter = letter
        self.wave = wave
        let target = signalArcRestingTarget(moment)
        _inner = State(initialValue: target)
        _outer = State(initialValue: target)
        _lastMoment = State(initialValue: moment)
    }

    var body: some View {
        Canvas { ctx, bounds in
            let s = bounds.width / 1024
            ctx.scaleBy(x: s, y: s)
            var letterPath = Path()
            letterPath.addLines(Monogram.letterPoints)
            letterPath.closeSubpath()
            ctx.fill(letterPath, with: .color(letter))
            let dot = Path(ellipseIn: CGRect(
                x: Monogram.dotCenter.x - Monogram.dotRadius,
                y: Monogram.dotCenter.y - Monogram.dotRadius,
                width: Monogram.dotRadius * 2,
                height: Monogram.dotRadius * 2
            ))
            ctx.fill(dot, with: .color(wave))
            drawSignalArc(&ctx, path: Monogram.innerWave(), progress: inner, color: wave)
            drawSignalArc(&ctx, path: Monogram.outerWave(), progress: outer, color: wave)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
        // While connecting *and* motion isn't reduced, the `.task` below owns inner/outer
        // exclusively — these three only settle the mark once one of those two stops being true (a
        // real change while both still hold just restarts the loop below instead). Reduce motion
        // being on always wins over that ownership, in every one of the three: it has to snap the
        // arcs immediately no matter which of moment/connecting/reduceMotion just changed, or they
        // freeze mid-spring when the task sees its id change and bails out without ever settling
        // them. Mirrors Android's single `LaunchedEffect(moment, connecting, reduceMotion)`, whose
        // reduceMotion branch runs first and unconditionally, whichever of the three triggered it.
        .onChange(of: moment, initial: true) { _, _ in
            defer { lastMoment = moment }
            guard !connecting || reduceMotion else { return }
            updateSignalAnimation(moment: moment, previousMoment: lastMoment, reduceMotion: reduceMotion, inner: $inner, outer: $outer)
        }
        .onChange(of: connecting) { _, isConnecting in
            guard !isConnecting || reduceMotion else { return }
            updateSignalAnimation(moment: moment, previousMoment: moment, reduceMotion: reduceMotion, inner: $inner, outer: $outer)
        }
        .onChange(of: reduceMotion) { _, isReduced in
            guard !connecting || isReduced else { return }
            updateSignalAnimation(moment: moment, previousMoment: moment, reduceMotion: reduceMotion, inner: $inner, outer: $outer)
        }
        .task(id: ConnectingKey(connecting: connecting, reduceMotion: reduceMotion)) {
            guard connecting, !reduceMotion else { return }
            let cycleSeconds = SignalMotionSpec.inInnerDelay + SignalMotionSpec.inDuration + SignalMotionSpec.connectingGap
            while !Task.isCancelled {
                inner = 0
                outer = 0
                withAnimation(SignalMotionSpec.inEasing.delay(SignalMotionSpec.inOuterDelay)) { outer = 1 }
                withAnimation(SignalMotionSpec.inEasing.delay(SignalMotionSpec.inInnerDelay)) { inner = 1 }
                try? await Task.sleep(nanoseconds: UInt64(cycleSeconds * 1_000_000_000))
            }
        }
    }
}

/// An [AnimatedMonogram] whose moment is derived the same way [SignalActiveMark] derives a
/// [SignalMark]'s — see its doc comment.
struct ActiveAnimatedMonogram: View {
    var active: Bool
    var connecting: Bool = false
    var size: CGFloat = 36
    var letter: Color = RabbleColors.ink
    var wave: Color = RabbleColors.accent
    @State private var moment: SignalMoment

    init(active: Bool, connecting: Bool = false, size: CGFloat = 36, letter: Color = RabbleColors.ink, wave: Color = RabbleColors.accent) {
        self.active = active
        self.connecting = connecting
        self.size = size
        self.letter = letter
        self.wave = wave
        _moment = State(initialValue: active ? .out : .quiet)
    }

    var body: some View {
        AnimatedMonogram(moment: moment, connecting: connecting, size: size, letter: letter, wave: wave)
            .onChange(of: active) { _, isActive in
                moment = isActive ? .out : (moment == .out ? .reverse : .quiet)
            }
    }
}
