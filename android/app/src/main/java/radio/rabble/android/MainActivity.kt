package radio.rabble.android

import android.media.AudioManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import radio.rabble.android.ui.AboutScreen
import radio.rabble.android.ui.AdminScreen
import radio.rabble.android.ui.CreateShowScreen
import radio.rabble.android.ui.HomeScreen
import radio.rabble.android.ui.HostScreen
import radio.rabble.android.ui.LoginScreen
import radio.rabble.android.ui.MeScreen
import radio.rabble.android.ui.PlansScreen
import radio.rabble.android.ui.RabbleTheme
import radio.rabble.android.ui.rabblePalette
import radio.rabble.android.ui.ThemePreference
import androidx.core.view.WindowCompat
import androidx.compose.runtime.LaunchedEffect
import radio.rabble.android.ui.ShowScreen
import radio.rabble.android.ui.StationScreen
import java.net.URLDecoder
import java.net.URLEncoder

class MainActivity : ComponentActivity() {
    /** Show id from a tapped reminder notification; consumed by RabbleNav. */
    private val pendingShowId = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // Volume keys adjust media volume, which is what listeners and the pre-show music use.
        volumeControlStream = AudioManager.STREAM_MUSIC
        pendingShowId.value = intent?.getStringExtra(Reminders.EXTRA_SHOW_ID)
        val app = application as RabbleApp
        ThemePreference.load(this)
        val debugAbout = BuildConfig.DEBUG && intent?.getBooleanExtra("dbg_about", false) == true
        setContent {
            val dark = rabblePalette().isDark
            // enableEdgeToEdge draws behind transparent bars; only the icon contrast needs to follow the palette.
            LaunchedEffect(dark) {
                WindowCompat.getInsetsController(window, window.decorView).apply {
                    isAppearanceLightStatusBars = !dark
                    isAppearanceLightNavigationBars = !dark
                }
            }
            RabbleTheme { RabbleNav(app, pendingShowId, debugAbout) }
        }
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        pendingShowId.value = intent.getStringExtra(Reminders.EXTRA_SHOW_ID)
    }
}

object Routes {
    const val HOME = "home"
    const val STATION = "station/{tag}"
    const val SHOW = "show/{id}?autoJoin={autoJoin}"
    const val HOST = "host/{did}"
    const val CREATE = "create"
    const val LOGIN = "login"
    const val ME = "me"
    const val ADMIN = "admin"
    const val ABOUT = "about"
    const val PLANS = "plans"
    fun station(tag: String) = "station/" + URLEncoder.encode(tag, "UTF-8")
    fun show(id: String, autoJoin: Boolean = false) = "show/$id?autoJoin=$autoJoin"
    fun host(did: String) = "host/" + URLEncoder.encode(did, "UTF-8")
}

@Composable
fun RabbleNav(
    app: RabbleApp,
    pendingShowId: androidx.compose.runtime.MutableState<String?>,
    debugAbout: Boolean = false,
) {
    val nav = rememberNavController()
    // Bumped after login/logout so screens re-check the session.
    var sessionVersion by remember { mutableStateOf(0) }

    // A reminder notification was tapped: jump to that show.
    val wanted = pendingShowId.value
    androidx.compose.runtime.LaunchedEffect(wanted) {
        if (wanted != null) {
            pendingShowId.value = null
            nav.navigate(Routes.show(wanted))
        }
    }

    NavHost(navController = nav, startDestination = if (debugAbout) Routes.ABOUT else Routes.HOME) {
        composable(Routes.HOME) {
            HomeScreen(
                api = app.api,
                session = app.session,
                sessionVersion = sessionVersion,
                onOpenShow = { nav.navigate(Routes.show(it)) },
                onOpenStation = { nav.navigate(Routes.station(it)) },
                onOpenHost = { nav.navigate(Routes.host(it)) },
                onCreateShow = { nav.navigate(Routes.CREATE) },
                onLogin = { nav.navigate(Routes.LOGIN) },
                onOpenMe = { nav.navigate(Routes.ME) },
                onOpenPlans = { nav.navigate(Routes.PLANS) },
            )
        }
        composable(Routes.CREATE) {
            CreateShowScreen(
                api = app.api,
                // The show replaces the create screen, so leaving it (or
                // pressing back) lands where the create flow was opened from.
                onStarted = {
                    nav.navigate(Routes.show(it, autoJoin = true)) {
                        popUpTo(Routes.CREATE) { inclusive = true }
                    }
                },
                onScheduled = { nav.popBackStack() },
                onBack = { nav.popBackStack() },
                onOpenPlans = { nav.navigate(Routes.PLANS) },
            )
        }
        composable(Routes.ME) {
            MeScreen(
                api = app.api,
                sessionVersion = sessionVersion,
                onOpenShow = { nav.navigate(Routes.show(it)) },
                // Same as the create flow above: the show replaces the Me
                // screen, so leaving it lands where the Me screen was opened
                // from.
                onStartedShow = {
                    nav.navigate(Routes.show(it, autoJoin = true)) {
                        popUpTo(Routes.ME) { inclusive = true }
                    }
                },
                onOpenAdmin = { nav.navigate(Routes.ADMIN) },
                onOpenAbout = { nav.navigate(Routes.ABOUT) },
                onOpenPlans = { nav.navigate(Routes.PLANS) },
                onLogout = {
                    // Read before clear(): deregister() dispatches to a background coroutine,
                    // and clear()'s synchronous cookie wipe would otherwise win that race.
                    PushRegistration.deregister(app.api, app.session.cookieHeader())
                    app.session.clear()
                    sessionVersion++
                    nav.popBackStack(Routes.HOME, inclusive = false)
                },
                onBack = { nav.popBackStack() },
            )
        }
        composable(Routes.ADMIN) {
            AdminScreen(api = app.api, onBack = { nav.popBackStack() })
        }
        composable(Routes.ABOUT) {
            AboutScreen(
                onBack = { nav.popBackStack() },
                activeServer = app.baseUrl,
                onServerSelected = { url ->
                    app.switchServer(url)
                    // Every screen in the back stack holds the old server's
                    // data, so reset to a fresh home instead of popping one step.
                    sessionVersion++
                    nav.navigate(Routes.HOME) {
                        popUpTo(nav.graph.startDestinationId) { inclusive = true }
                    }
                },
            )
        }
        composable(Routes.PLANS) {
            PlansScreen(api = app.api, onBack = { nav.popBackStack() })
        }
        composable(Routes.STATION) { entry ->
            val tag = URLDecoder.decode(entry.arguments?.getString("tag") ?: "", "UTF-8")
            StationScreen(
                api = app.api,
                session = app.session,
                tag = tag,
                onOpenShow = { nav.navigate(Routes.show(it)) },
                onOpenHost = { nav.navigate(Routes.host(it)) },
                onBack = { nav.popBackStack() },
            )
        }
        composable(
            Routes.SHOW,
            arguments = listOf(navArgument("autoJoin") { defaultValue = "false" }),
        ) { entry ->
            val id = entry.arguments?.getString("id") ?: ""
            val autoJoin = entry.arguments?.getString("autoJoin") == "true"
            ShowScreen(
                app = app,
                showId = id,
                autoJoin = autoJoin,
                sessionVersion = sessionVersion,
                onLogin = { nav.navigate(Routes.LOGIN) },
                onBack = { nav.popBackStack() },
                onOpenMe = { nav.navigate(Routes.ME) },
                onOpenHost = { nav.navigate(Routes.host(it)) },
            )
        }
        composable(Routes.HOST) { entry ->
            val did = URLDecoder.decode(entry.arguments?.getString("did") ?: "", "UTF-8")
            HostScreen(
                api = app.api,
                session = app.session,
                hostDid = did,
                onOpenShow = { nav.navigate(Routes.show(it)) },
                onOpenStation = { nav.navigate(Routes.station(it)) },
                onBack = { nav.popBackStack() },
            )
        }
        composable(Routes.LOGIN) {
            LoginScreen(
                baseUrl = app.baseUrl,
                session = app.session,
                onDone = { PushRegistration.register(app); sessionVersion++; nav.popBackStack() },
            )
        }
    }
}
