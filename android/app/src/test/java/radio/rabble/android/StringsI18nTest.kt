package radio.rabble.android

import java.io.File
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element

/**
 * Issue #498: a key added to values/strings.xml with no values-ja/strings.xml
 * entry must fail a test, the same way tests/i18n/messages.test.ts does for
 * the web app's message files.
 */
class StringsI18nTest {

    private fun resDir(): File {
        var dir = File(System.getProperty("user.dir") ?: ".").absoluteFile
        repeat(6) {
            val candidate = File(dir, "app/src/main/res")
            if (candidate.isDirectory) return candidate
            val direct = File(dir, "src/main/res")
            if (direct.isDirectory) return direct
            dir = dir.parentFile ?: return@repeat
        }
        error("could not find src/main/res above ${System.getProperty("user.dir")}")
    }

    private fun parseStrings(file: File): Map<String, String> {
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
        val nodes = doc.getElementsByTagName("string")
        return (0 until nodes.length).associate { i ->
            val el = nodes.item(i) as Element
            el.getAttribute("name") to el.textContent
        }
    }

    private fun parsePlurals(file: File): Map<String, Map<String, String>> {
        val doc = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(file)
        val nodes = doc.getElementsByTagName("plurals")
        return (0 until nodes.length).associate { i ->
            val el = nodes.item(i) as Element
            val items = el.getElementsByTagName("item")
            val quantities = (0 until items.length).associate { j ->
                val item = items.item(j) as Element
                item.getAttribute("quantity") to item.textContent
            }
            el.getAttribute("name") to quantities
        }
    }

    /** Matches `%1$d` / `%1$s` and bare `%s` / `%d` alike: enough to compare argument shape without a full format-string parser. */
    private fun placeholders(s: String): List<String> = Regex("%\\d*\\$?[sd]").findAll(s).map { it.value }.toList().sorted()

    private val en = resDir().resolve("values/strings.xml")
    private val ja = resDir().resolve("values-ja/strings.xml")
    private val enStrings = parseStrings(en)
    private val jaStrings = parseStrings(ja)
    private val enPlurals = parsePlurals(en)
    private val jaPlurals = parsePlurals(ja)

    @Test
    fun `every default string has a ja translation and vice versa`() {
        assertEquals("values-ja strings.xml has keys values strings.xml lacks", emptyList<String>(), jaStrings.keys.filter { it !in enStrings }.sorted())
        assertEquals("values strings.xml has keys values-ja strings.xml lacks", emptyList<String>(), enStrings.keys.filter { it !in jaStrings }.sorted())
    }

    @Test
    fun `every default plurals resource has a ja translation and vice versa`() {
        assertEquals("values-ja has plurals values lacks", emptyList<String>(), jaPlurals.keys.filter { it !in enPlurals }.sorted())
        assertEquals("values has plurals values-ja lacks", emptyList<String>(), enPlurals.keys.filter { it !in jaPlurals }.sorted())
    }

    @Test
    fun `no empty string or plurals item in either locale`() {
        for ((name, value) in enStrings) assertTrue("values:$name is blank", value.isNotBlank())
        for ((name, value) in jaStrings) assertTrue("values-ja:$name is blank", value.isNotBlank())
        for ((name, quantities) in enPlurals) for ((q, v) in quantities) assertTrue("values:$name[$q] is blank", v.isNotBlank())
        for ((name, quantities) in jaPlurals) for ((q, v) in quantities) assertTrue("values-ja:$name[$q] is blank", v.isNotBlank())
    }

    @Test
    fun `ja plurals declare at least the other quantity`() {
        for (name in enPlurals.keys) {
            assertTrue("values-ja:$name is missing the 'other' quantity", jaPlurals[name]?.containsKey("other") == true)
        }
    }

    @Test
    fun `every string keeps the same format placeholders in ja`() {
        for ((name, enValue) in enStrings) {
            val jaValue = jaStrings[name] ?: continue
            assertEquals(name, placeholders(enValue), placeholders(jaValue))
        }
    }
}
