package expo.modules.treyamcomposereditor

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import org.json.JSONObject
import org.json.JSONArray

internal object TreyamComposerClipboard {
  // Pasted thread links become chips in JS; packages/shared/src/threadLinks.ts parses them.
  fun hasThreadLink(text: String): Boolean =
    text.contains("treyam-thread://v2/") || text.contains("https://app.treyam.in/threads/")

  // Clipboard bridges can echo our text back without its HTML context metadata.
  private var copiedContext: Pair<String, String>? = null

  private val htmlOpenTagRegex = Regex("<html(?=[\\s>])", RegexOption.IGNORE_CASE)
  private val htmlFragmentAttrRegex =
    Regex(
      """^(?:\s*<!DOCTYPE[^>]*>)?\s*<(?:html|div|pre)\b[^>]*""" +
        """\bdata-treyam-context-fragment=(?:"[^"]+"|'[^']+')""",
      RegexOption.IGNORE_CASE
    )

  private fun hasContextFragmentAttribute(html: String): Boolean =
    htmlFragmentAttrRegex.containsMatchIn(html)

  private fun filterFragment(text: String, fragment: String): Pair<String, String>? {
    val payload = try {
      JSONObject(fragment)
    } catch (_: Exception) {
      null
    }
    val records = payload?.optJSONArray("records")
    if (payload == null || records == null) return null
    val all = (0 until records.length()).map { records.getJSONObject(it) }
    val selected = all.filter { text.contains("/${it.optString("contextId")})") }.toMutableList()
    val screenshots = selected.map { it.optString("screenshotContextId") }.toSet()
    selected.addAll(
      all.filter {
        screenshots.contains(it.optString("contextId")) &&
          !selected.contains(it)
      }
    )
    return if (selected.isEmpty()) {
      null
    } else {
      payload.put("records", JSONArray(selected))
      val serialized = payload.toString()
      val encoded = java.net.URLEncoder.encode(serialized, "UTF-8").replace("+", "%20")
      serialized to encoded
    }
  }

  private fun htmlWithFragment(existingHtml: String?, text: String, encoded: String): String =
    when {
      existingHtml.isNullOrEmpty() -> {
        val escaped = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        "<pre data-treyam-context-fragment=\"$encoded\">$escaped</pre>"
      }
      hasContextFragmentAttribute(existingHtml) -> existingHtml
      else -> {
        val match = htmlOpenTagRegex.find(existingHtml)
        if (match != null) {
          existingHtml.replaceRange(
            match.range,
            "${match.value} data-treyam-context-fragment=\"$encoded\""
          )
        } else {
          "<div data-treyam-context-fragment=\"$encoded\">$existingHtml</div>"
        }
      }
    }

  @Synchronized
  fun write(context: Context, text: String, fragment: String) {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val filtered = filterFragment(text, fragment)
    if (filtered == null) {
      copiedContext = null
      clipboard.setPrimaryClip(ClipData.newPlainText("TREYAM", text))
      return
    }
    val (serialized, encoded) = filtered
    copiedContext = text to serialized
    clipboard.setPrimaryClip(
      ClipData.newHtmlText(
        "TREYAM",
        text,
        htmlWithFragment(null, text, encoded)
      )
    )
  }

  @Synchronized
  fun attach(context: Context, text: String, fragment: String, expectedText: String? = null) {
    val filtered = filterFragment(text, fragment) ?: return
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val clip = clipboard.primaryClip
    val item = if (clip != null && clip.itemCount > 0) clip.getItemAt(0) else null
    if (item?.text?.toString() != (expectedText ?: text)) return
    val (serialized, encoded) = filtered
    copiedContext = text to serialized
    clipboard.setPrimaryClip(
      ClipData.newHtmlText(
        "TREYAM",
        text,
        htmlWithFragment(item.htmlText, text, encoded)
      )
    )
  }

  @Synchronized
  fun read(context: Context): Map<String, String> {
    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
    val clip = clipboard.primaryClip
    val item = if (clip != null && clip.itemCount > 0) clip.getItemAt(0) else null
    val text = item?.text?.toString() ?: ""
    val html = item?.htmlText ?: ""
    val copied = copiedContext?.takeIf {
      clip?.itemCount == 1 && item?.uri == null && it.first == text
    }
    if (copied == null) copiedContext = null
    return mapOf(
      "text" to text,
      "html" to html,
      "fragment" to
        if (!hasContextFragmentAttribute(html)) copied?.second.orEmpty() else ""
    )
  }
}

class TreyamComposerEditorModule : Module() {
  @Suppress("LongMethod") // A flat list of the view's props and events.
  override fun definition() = ModuleDefinition {
    Name("TreyamComposerEditor")

    AsyncFunction("writeContextClipboard") { text: String, fragment: String ->
      TreyamComposerClipboard.write(requireNotNull(appContext.reactContext), text, fragment)
    }

    AsyncFunction("attachContextClipboard") {
        text: String,
        fragment: String,
        expectedText: String?
      ->
      TreyamComposerClipboard.attach(
        requireNotNull(appContext.reactContext),
        text,
        fragment,
        expectedText
      )
    }

    View(TreyamComposerEditorView::class) {
      Prop("controlledDocumentJson") { view: TreyamComposerEditorView, documentJson: String ->
        view.setControlledDocumentJson(documentJson)
      }
      Prop("themeJson") { view: TreyamComposerEditorView, themeJson: String ->
        view.setThemeJson(themeJson)
      }
      Prop("clipboardFragment") { view: TreyamComposerEditorView, fragment: String ->
        view.setClipboardFragment(fragment)
      }
      Prop("placeholder") { view: TreyamComposerEditorView, placeholder: String ->
        view.setPlaceholder(placeholder)
      }
      Prop("placeholderHint") { view: TreyamComposerEditorView, placeholderHint: String ->
        view.setPlaceholderHint(placeholderHint)
      }
      Prop("fontFamily") { view: TreyamComposerEditorView, fontFamily: String ->
        view.setFontFamily(fontFamily)
      }
      Prop("fontSize") { view: TreyamComposerEditorView, fontSize: Double ->
        view.setFontSize(fontSize.toFloat())
      }
      Prop("lineHeight") { view: TreyamComposerEditorView, lineHeight: Double ->
        view.setLineHeight(lineHeight.toFloat())
      }
      Prop("contentInsetVertical") { view: TreyamComposerEditorView, contentInsetVertical: Double ->
        view.setContentInsetVertical(contentInsetVertical.toInt())
      }

      Prop("singleLineCentered") { view: TreyamComposerEditorView, singleLineCentered: Boolean ->
        view.setSingleLineCentered(singleLineCentered)
      }
      Prop("editable") { view: TreyamComposerEditorView, editable: Boolean ->
        view.setEditable(editable)
      }
      Prop("readOnly") { view: TreyamComposerEditorView, readOnly: Boolean ->
        view.setReadOnly(readOnly)
      }
      Prop("enterBehavior") { view: TreyamComposerEditorView, behavior: String ->
        view.setEnterBehavior(behavior)
      }
      Prop("submitEnabled") { view: TreyamComposerEditorView, enabled: Boolean ->
        view.setSubmitEnabled(enabled)
      }
      Prop("scrollEnabled") { view: TreyamComposerEditorView, scrollEnabled: Boolean ->
        view.setScrollEnabled(scrollEnabled)
      }
      Prop("autoFocus") { view: TreyamComposerEditorView, autoFocus: Boolean ->
        view.setAutoFocus(autoFocus)
      }
      Prop("autoCorrect") { view: TreyamComposerEditorView, autoCorrect: Boolean ->
        view.setAutoCorrect(autoCorrect)
      }
      Prop("spellCheck") { view: TreyamComposerEditorView, spellCheck: Boolean ->
        view.setSpellCheck(spellCheck)
      }
      Prop("textPasteThresholdBytes") { view: TreyamComposerEditorView, threshold: Int ->
        view.setTextPasteThresholdBytes(threshold)
      }
      Prop("maxInputChars") { view: TreyamComposerEditorView, maxInputChars: Int ->
        view.setMaxInputChars(maxInputChars)
      }

      Events(
        "onComposerChange",
        "onComposerSelectionChange",
        "onComposerFocus",
        "onComposerBlur",
        "onComposerSubmit",
        "onComposerPasteImages",
        "onComposerContextPress",
        "onComposerPasteContext",
        "onComposerPasteText",
        "onComposerContentSizeChange",
      )

      AsyncFunction("focus") { view: TreyamComposerEditorView ->
        view.focusEditor()
      }
      AsyncFunction("blur") { view: TreyamComposerEditorView ->
        view.blurEditor()
      }
      AsyncFunction("readState") { view: TreyamComposerEditorView ->
        view.readState()
      }
      AsyncFunction("setSelection") { view: TreyamComposerEditorView, start: Int, end: Int ->
        view.setSelection(start, end)
      }
    }
  }
}
