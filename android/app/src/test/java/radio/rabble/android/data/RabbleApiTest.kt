package radio.rabble.android.data

import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import java.util.Locale

class RabbleApiTest {

    private lateinit var server: MockWebServer
    private lateinit var api: RabbleApi

    @Before
    fun setUp() {
        server = MockWebServer()
        server.start()
        val session = mockk<SessionStore>()
        every { session.cookieHeader() } returns "bs_spaces_session=abc"
        api = RabbleApi(server.url("/").toString().trimEnd('/'), session)
    }

    @After
    fun tearDown() {
        server.shutdown()
    }

    // join

    @Test
    fun `join posts an empty body to the join route with the session cookie`() = runBlocking {
        server.enqueue(MockResponse().setBody(minimalJoinResponseJson))

        api.join("show-1")

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/spaces/show-1/join", request.path)
        assertEquals("{}", request.body.readUtf8())
        assertEquals("bs_spaces_session=abc", request.getHeader("Cookie"))
    }

    @Test
    fun `requests carry the device language in an Accept-Language header`() = runBlocking {
        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.JAPANESE)
            server.enqueue(MockResponse().setBody(minimalJoinResponseJson))

            api.join("show-1")

            val header = server.takeRequest().getHeader("Accept-Language")
            assertNotNull("expected an Accept-Language header naming the device language", header)
            assertTrue(
                "expected the device language ja in the Accept-Language header, got: $header",
                header!!.startsWith("ja"),
            )
        } finally {
            Locale.setDefault(previous)
        }
    }

    @Test
    fun `join parses a response missing role, anonymous and iceServers instead of throwing`() = runBlocking {
        server.enqueue(MockResponse().setBody(minimalJoinResponseJson))

        val join = api.join("show-1")

        assertEquals("tok", join.token)
        assertEquals("wss://live.rabble.radio", join.wsUrl)
        assertEquals("audience", join.role)
        assertFalse(join.anonymous)
        assertTrue(join.iceServers.isEmpty())
    }

    @Test
    fun `join throws ApiException with the server's error code on a non-2xx response`() = runBlocking {
        server.enqueue(
            MockResponse()
                .setResponseCode(404)
                .setBody("""{"error":"not_found","message":"Show not found"}""")
        )

        val error = try {
            api.join("show-1")
            null
        } catch (e: ApiException) {
            e
        }

        assertEquals(404, error?.status)
        assertEquals("not_found", error?.code)
    }

    // search

    @Test
    fun `search asks the search route with the encoded query, the device language, and parses its spaces`() =
        runBlocking {
            val previous = Locale.getDefault()
            try {
                Locale.setDefault(Locale.JAPANESE)
                server.enqueue(MockResponse().setBody("""{"query":"ship","spaces":[$minimalShowJson]}"""))

                val shows = api.search("ship it")

                val request = server.takeRequest()
                assertEquals("GET", request.method)
                assertEquals("/api/search?q=ship+it&locale=ja", request.path)
                assertEquals("bs_spaces_session=abc", request.getHeader("Cookie"))
                assertEquals("Ship It Friday", shows.single().title)
            } finally {
                Locale.setDefault(previous)
            }
        }

    @Test
    fun `search with a blank query asks nothing and returns nothing`() = runBlocking {
        assertEquals(emptyList<Show>(), api.search("   "))
        assertEquals(0, server.requestCount)
    }

    // locale

    @Test
    fun `listShows sends the device language as a locale query param`() = runBlocking {
        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.JAPANESE)
            server.enqueue(MockResponse().setBody("""{"spaces":[$minimalShowJson]}"""))

            api.listShows()

            assertEquals("/api/spaces?locale=ja", server.takeRequest().path)
        } finally {
            Locale.setDefault(previous)
        }
    }

    @Test
    fun `hostPage sends the device language as a locale query param`() = runBlocking {
        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.JAPANESE)
            server.enqueue(MockResponse().setBody("""{"host":{"did":"did:plc:h","handle":"h.bsky.social"}}"""))

            api.hostPage("did:plc:h")

            assertEquals("/api/hosts/did:plc:h?locale=ja", server.takeRequest().path)
        } finally {
            Locale.setDefault(previous)
        }
    }

    @Test
    fun `createShow sends the device language in the body`() = runBlocking {
        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.JAPANESE)
            server.enqueue(MockResponse().setBody("""{"space":$minimalShowJson}"""))

            api.createShow(title = "Test", tags = emptyList(), startNow = true)

            val request = server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/api/spaces", request.path)
            assertEquals("ja", JSONObject(request.body.readUtf8()).getString("locale"))
        } finally {
            Locale.setDefault(previous)
        }
    }

    @Test
    fun `startShow sends the device language in the body`() = runBlocking {
        val previous = Locale.getDefault()
        try {
            Locale.setDefault(Locale.JAPANESE)
            server.enqueue(MockResponse().setBody("""{"space":$minimalShowJson}"""))

            api.startShow()

            val request = server.takeRequest()
            assertEquals("POST", request.method)
            assertEquals("/api/spaces", request.path)
            val body = JSONObject(request.body.readUtf8())
            assertTrue(body.getBoolean("startNow"))
            assertEquals("ja", body.getString("locale"))
        } finally {
            Locale.setDefault(previous)
        }
    }

    // stageAction

    @Test
    fun `stageAction posts the action in the request body`() = runBlocking {
        server.enqueue(MockResponse().setBody("{}"))

        api.stageAction("show-1", "leave")

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/spaces/show-1/stage", request.path)
        assertEquals("""{"action":"leave"}""", JSONObject(request.body.readUtf8()).toString())
    }

    @Test
    fun `stageAction parses a response missing token, wsUrl and role instead of throwing`() = runBlocking {
        server.enqueue(MockResponse().setBody("{}"))

        val response = api.stageAction("show-1", "leave")

        assertNull(response.token)
        assertNull(response.wsUrl)
        assertNull(response.role)
    }

    // blockListener

    @Test
    fun `blockListener posts the block action with the show scope`() = runBlocking {
        server.enqueue(MockResponse().setBody("{}"))

        api.blockListener("show-1", "did:plc:target", "show")

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/spaces/show-1/stage", request.path)
        val body = JSONObject(request.body.readUtf8())
        assertEquals("block", body.getString("action"))
        assertEquals("did:plc:target", body.getString("targetIdentity"))
        assertEquals("show", body.getString("scope"))
    }

    @Test
    fun `blockListener posts the network scope for an all-AT-apps block`() = runBlocking {
        server.enqueue(MockResponse().setBody("{}"))

        api.blockListener("show-1", "did:plc:target", "network")

        val request = server.takeRequest()
        assertEquals("/api/spaces/show-1/stage", request.path)
        val body = JSONObject(request.body.readUtf8())
        assertEquals("block", body.getString("action"))
        assertEquals("did:plc:target", body.getString("targetIdentity"))
        assertEquals("network", body.getString("scope"))
    }

    @Test
    fun `blockListener surfaces the server error when the scope is rejected`() = runBlocking {
        server.enqueue(
            MockResponse()
                .setResponseCode(400)
                .setBody("""{"error":"validation_error","message":"scope must be 'show' or 'network'."}""")
        )

        val error = try {
            api.blockListener("show-1", "did:plc:target", "bogus")
            null
        } catch (e: ApiException) {
            e
        }

        assertEquals(400, error?.status)
        assertEquals("validation_error", error?.code)
    }

    // setOnAir

    @Test
    fun `setOnAir posts the start action and parses endsAt and maxShowMinutes`() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"ok":true,"space":$minimalShowJson,"endsAt":"2026-12-04T13:15:00.000Z","maxShowMinutes":75}"""
            )
        )

        val result = api.setOnAir("show-1", true)

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/spaces/show-1/live", request.path)
        val body = JSONObject(request.body.readUtf8())
        assertEquals("start", body.getString("action"))
        assertFalse(body.has("reason"))
        assertEquals("2026-12-04T13:15:00.000Z", result.endsAt)
        assertEquals(75, result.maxShowMinutes)
    }

    @Test
    fun `setOnAir posts the end action with the duration_limit reason when given`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"ok":true,"space":$minimalShowJson}"""))

        val result = api.setOnAir("show-1", false, reason = "duration_limit")

        val body = JSONObject(server.takeRequest().body.readUtf8())
        assertEquals("end", body.getString("action"))
        assertEquals("duration_limit", body.getString("reason"))
        assertNull(result.endsAt)
        assertNull(result.maxShowMinutes)
    }

    @Test
    fun `setOnAir omits reason for a normal manual end`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"ok":true,"space":$minimalShowJson}"""))

        api.setOnAir("show-1", false)

        val body = JSONObject(server.takeRequest().body.readUtf8())
        assertFalse(body.has("reason"))
    }

    // adminOverview / adminAction

    @Test
    fun `adminOverview parses the overview counts and user list`() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"overview":{"totalUsers":10,"bannedUsers":1,"totalShows":5,"liveNow":2,"totalSessions":20,"buildId":"abc123"},
                   |"users":[{"did":"did:plc:a","handle":"alice.bsky.social","createdAt":"2026-11-01T00:00:00.000Z","bannedAt":null,"banReason":null}]}"""
                    .trimMargin()
            )
        )

        val response = api.adminOverview()

        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("/api/admin/overview", request.path)
        assertEquals("bs_spaces_session=abc", request.getHeader("Cookie"))
        assertEquals(10, response.overview?.totalUsers)
        assertEquals(1, response.users.size)
        assertEquals("did:plc:a", response.users[0].did)
    }

    @Test
    fun `adminOverview throws ApiException with the 404 the server answers for a moderator or any non-admin`() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(404).setBody("""{"error":"not_found"}"""))

        val error = try {
            api.adminOverview()
            null
        } catch (e: ApiException) {
            e
        }

        assertEquals(404, error?.status)
    }

    @Test
    fun `adminUsers parses a null overview and the user list, with canAct`() = runBlocking {
        server.enqueue(
            MockResponse().setBody(
                """{"users":[{"did":"did:plc:a","handle":"alice.bsky.social","createdAt":"2026-11-01T00:00:00.000Z","bannedAt":null,"banReason":null,"canAct":false}]}"""
            )
        )

        val response = api.adminUsers()

        val request = server.takeRequest()
        assertEquals("GET", request.method)
        assertEquals("/api/admin/users", request.path)
        assertNull(response.overview)
        assertEquals(1, response.users.size)
        assertEquals("did:plc:a", response.users[0].did)
        assertEquals(false, response.users[0].canAct)
    }

    @Test
    fun `adminAction posts did, action and the reason when given`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))

        api.adminAction("did:plc:a", "ban", "spam")

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/admin/users", request.path)
        val body = JSONObject(request.body.readUtf8())
        assertEquals(3, body.length())
        assertEquals("did:plc:a", body.getString("did"))
        assertEquals("ban", body.getString("action"))
        assertEquals("spam", body.getString("reason"))
    }

    @Test
    fun `adminAction omits reason when none is given`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"ok":true}"""))

        api.adminAction("did:plc:a", "kick")

        val body = JSONObject(server.takeRequest().body.readUtf8())
        assertFalse(body.has("reason"))
    }

    // registerDevice / unregisterDevice

    @Test
    fun `registerDevice posts the token, android platform and app version`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"id":"dev-1","count":2}"""))

        val count = api.registerDevice("fcm-token", "1.2.3")

        val request = server.takeRequest()
        assertEquals("POST", request.method)
        assertEquals("/api/push/device", request.path)
        val body = JSONObject(request.body.readUtf8())
        assertEquals("fcm-token", body.getString("token"))
        assertEquals("android", body.getString("platform"))
        assertEquals("1.2.3", body.getString("appVersion"))
        assertEquals(2, count)
    }

    @Test
    fun `unregisterDevice sends DELETE with the token and the current session cookie`() = runBlocking {
        server.enqueue(MockResponse().setBody("""{"removed":true}"""))

        val removed = api.unregisterDevice("fcm-token")

        val request = server.takeRequest()
        assertEquals("DELETE", request.method)
        assertEquals("/api/push/device", request.path)
        assertEquals("fcm-token", JSONObject(request.body.readUtf8()).getString("token"))
        assertEquals("bs_spaces_session=abc", request.getHeader("Cookie"))
        assertTrue(removed)
    }

    @Test
    fun `unregisterDevice sends a given cookie instead of the session's current one`() = runBlocking {
        // Logging out clears the session cookie right after dispatching this call; the
        // caller passes a snapshot taken before that so the request still authenticates.
        server.enqueue(MockResponse().setBody("""{"removed":true}"""))

        api.unregisterDevice("fcm-token", cookie = "bs_spaces_session=snapshot")

        val request = server.takeRequest()
        assertEquals("bs_spaces_session=snapshot", request.getHeader("Cookie"))
    }

    // reportCrash

    @Test
    fun `reportCrash sends no app secret header when CRASH_REPORT_SECRET is unset`() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(204))

        api.reportCrash("java.lang.NullPointerException", "boom", "stack", "ShowScreen")

        val request = server.takeRequest()
        assertEquals("/api/crashes", request.path)
        assertNull(request.getHeader("X-Rabble-App-Secret"))
    }

    companion object {
        private const val minimalJoinResponseJson = """{"token":"tok","wsUrl":"wss://live.rabble.radio"}"""

        /** Only the fields Show.fromJson requires (ModelsTest's fullShowJson has the rest). */
        private const val minimalShowJson =
            """{"id":"show-1","title":"Ship It Friday","host":{"did":"did:plc:host","handle":"host.bsky.social"}}"""
    }
}
