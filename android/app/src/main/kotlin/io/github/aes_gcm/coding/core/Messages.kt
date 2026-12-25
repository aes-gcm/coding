// What the computer says (src/remote/api.ts, src/control/protocol.ts, src/control/view.ts), as far as it is shown.
package io.github.aes_gcm.coding.core

class HostInfo(j: Json) {
    val name = j["name"].string ?: "Computer"
    val version = j["version"].string ?: ""
}

enum class AskKind { permission, question, plan }

private fun time(j: Json): Long? = j.long?.takeIf { it > 0 }

data class SessionSummary(
    val id: String, val title: String, val cwd: String, val busy: Boolean, val since: Long?, val asks: List<AskKind>, val started: Double, val chatId: String?,
    /** false: it runs an older coding and can only be restarted. */
    val control: Boolean,
) {
    companion object {
        fun read(j: Json): SessionSummary? = SessionSummary(
            j["sid"].string ?: return null, j["title"].string ?: "Session", j["cwd"].string ?: "", j["busy"].bool, time(j["since"]),
            j["asks"].strings.mapNotNull { a -> AskKind.entries.find { it.name == a } }, j["started"].number ?: 0.0, j["chatId"].string, j["control"].bool,
        )
    }
}

data class ChatSummary(val id: String, val title: String, val cwd: String, val updated: Double, /** The model it was last used with. */ val model: String? = null) {
    companion object {
        fun read(j: Json): ChatSummary? = ChatSummary(j["id"].string ?: return null, j["title"].string ?: "Chat", j["cwd"].string ?: "", j["updated"].number ?: 0.0, j["model"].string)
    }
}

data class Model(val id: String, val group: String, val name: String) {
    companion object { fun read(j: Json): Model? { val ref = j["ref"].string ?: return null; return Model(ref, j["group"].string ?: "", j["name"].string ?: ref) } }
}

data class Device(val id: String, val name: String, val added: Double, val seen: Double, val me: Boolean) {
    companion object { fun read(j: Json): Device? = Device(j["id"].string ?: return null, j["name"].string ?: "Device", j["added"].number ?: 0.0, j["seen"].number ?: 0.0, j["me"].bool) }
}

// ---- one entry of a conversation ---------------------------------------------------

data class Item(
    val id: String, val kind: Kind, val date: Long, val text: String, val live: Boolean = false,
    /** There is more of it than was sent. */
    val more: Boolean = false,
    val ms: Double? = null, val source: String = "", val images: Int = 0, val level: String = "", val interrupted: Boolean = false, val error: String? = null, val tool: Tool? = null,
) {
    enum class Kind { user, assistant, thinking, tool, notice, compact, server, turn }

    data class Preview(val diff: String?, val text: String?, val added: Int, val removed: Int) {
        companion object {
            fun read(j: Json): Preview? = when (j["kind"].string) {
                "diff" -> Preview(j["diff"].string ?: "", null, j["added"].int ?: 0, j["removed"].int ?: 0)
                "text" -> Preview(null, j["text"].string ?: "", 0, 0)
                else -> null
            }
        }
    }

    /** `activity`: what a sub-agent did last. */
    data class Tool(val name: String, val title: String, val status: String, val summary: String?, val progress: String?, val preview: Preview?, val activity: List<String>) {
        val running: Boolean get() = status == "running" || status == "preparing"
        constructor(j: Json) : this(j["name"].string ?: "", j["title"].string ?: "", j["status"].string ?: "", j["summary"].string, j["progress"].string, Preview.read(j["preview"]), j["agent"]["activity"].strings)
    }

    /** Written by the user, and not by another session or a program. */
    val mine: Boolean get() = kind == Kind.user && (source == "prompt" || source == "queue")
    val going: Boolean get() = live || tool?.running == true
    /** Something an agent does, and not something that is said. */
    val step: Boolean get() = kind == Kind.thinking || kind == Kind.tool || kind == Kind.server

    companion object {
        fun read(j: Json): Item? {
            val kind = Kind.entries.find { it.name == j["k"].string } ?: return null
            return Item(
                j["id"].string ?: return null, kind, time(j["ts"]) ?: System.currentTimeMillis(), j["text"].string ?: "", j["live"].bool, j["more"].bool, j["ms"].number, j["source"].string ?: "",
                j["images"].int ?: 0, j["level"].string ?: "", j["interrupted"].bool, j["error"].string, if (kind == Kind.tool) Tool(j) else null,
            )
        }
    }
}

/** `about`: what the agent says that it is for. */
class Detail(j: Json) {
    val about = j["input"]["description"].string
    val text = j["text"].string
    val command = j["input"]["command"].string
    val diff = j["diff"]["diff"].string
    val images: List<ByteArray> = j["images"].array.mapNotNull { i -> i["data"].string?.let(::fromB64) }
}

// ---- what the agent waits for --------------------------------------------------------

data class Ask(val id: String, val body: Body) {
    data class Diff(val path: String, val diff: String, val added: Int, val removed: Int, val created: Boolean)
    data class Option(val label: String, val description: String?)
    data class Question(val question: String, val options: List<Option>, val multi: Boolean)
    sealed interface Body
    data class Permission(val tool: String, val title: String, val always: String, val command: String?, val description: String?, val text: String?, val agent: String?, val diff: Diff?) : Body
    data class Questions(val all: List<Question>) : Body
    data class Plan(val text: String) : Body

    class InWords(val placeholder: String, val value: (String) -> Json)

    /** What the message field means while the agent waits, if it means anything. */
    val inWords: InWords? get() = when (body) {
        is Permission -> InWords("Or say what to do instead") { obj("action" to "deny", "feedback" to it) }
        is Plan -> InWords("Or say what to change") { obj("approved" to false, "feedback" to it) }
        is Questions -> if (body.all.size == 1 && !body.all[0].multi) InWords("Or answer in your own words") { obj("answers" to mapOf(body.all[0].question to it)) } else null
    }

    companion object {
        fun read(j: Json): Ask? {
            val body = when (j["kind"].string) {
                "permission" -> {
                    val d = j["diff"]
                    Permission(
                        j["tool"].string ?: "", j["title"].string ?: "", j["always"].string ?: "", j["command"].string, j["description"].string, j["text"].string, j["agent"].string,
                        if (d.isNull) null else Diff(d["path"].string ?: "", d["diff"].string ?: "", d["added"].int ?: 0, d["removed"].int ?: 0, d["created"].bool),
                    )
                }
                "question" -> Questions(j["questions"].array.map { q -> Question(q["question"].string ?: "", q["options"].array.map { Option(it["label"].string ?: "", it["description"].string) }, q["multiSelect"].bool) })
                "plan" -> Plan(j["plan"].string ?: "")
                else -> return null
            }
            return Ask(j["id"].string ?: return null, body)
        }
    }
}

// ---- the state of a session ------------------------------------------------------------

data class Todo(val content: String, val status: String)
data class Agent(val id: String, val description: String)

/** `raw`: as it came; a change names only the parts that are new. */
data class SessionState(private val raw: Map<String, Json>) {
    constructor(j: Json) : this(j.fields)
    private val j get() = Json.Obj(raw)
    val title = raw["title"]?.string ?: "Session"
    val cwd = raw["cwd"]?.string ?: ""
    val model = j["model"]["title"].string ?: ""
    val modelRef = j["model"]["ref"].string ?: ""
    val effort = j["effort"].string ?: ""
    val efforts = j["efforts"].strings
    val mode = j["mode"].string ?: ""
    val chatId = j["chatId"].string
    val queued = j["queued"].strings
    val busy = j["busy"].bool
    /** What it is doing right now, in a word. */
    val phase = j["phase"].string ?: ""
    val since = time(j["since"])
    val todos = j["todos"].array.map { Todo(it["content"].string ?: "", it["status"].string ?: "") }
    val asks = j["asks"].array.mapNotNull(Ask::read)
    val agents = j["agents"].array.mapNotNull { a -> a["id"].string?.let { Agent(it, a["description"].string ?: "Agent") } }
    val used = j["context"]["used"].number ?: 0.0
    val limit = maxOf(1.0, j["context"]["limit"].number ?: 1.0)

    fun changed(j: Json) = SessionState(LinkedHashMap(raw).apply { for ((k, v) in j.fields) if (v.isNull) remove(k) else put(k, v) })
}

sealed interface SessionChange {
    class Snapshot(val epoch: String, val state: SessionState, val start: Int, val items: List<Item>) : SessionChange
    class View(val epoch: String, val put: List<Item>, val deltas: List<Delta>) : SessionChange
    class State(val change: Json) : SessionChange
    class Delta(val id: String, val at: Int, val text: String)

    companion object {
        fun read(m: Json): SessionChange? = when (m["t"].string) {
            "snapshot" -> Snapshot(m["epoch"].string ?: "", SessionState(m["state"]), m["start"].int ?: 0, m["items"].array.mapNotNull(Item::read))
            "view" -> View(m["epoch"].string ?: "", m["put"].array.mapNotNull(Item::read), m["deltas"].array.map { Delta(it["id"].string ?: "", it["at"].int ?: -1, it["text"].string ?: "") })
            "state" -> State(m["state"])
            else -> null
        }
    }
}

sealed interface HostMessage {
    class Locked(val host: HostInfo, val why: String?) : HostMessage
    class Ready(val ticket: String, val host: HostInfo, val device: String, val sessions: List<SessionSummary>) : HostMessage
    class Sessions(val all: List<SessionSummary>) : HostMessage
    class Session(val sid: String, val change: SessionChange) : HostMessage
    class Gone(val sid: String) : HostMessage
    /** Everything said so far in a dictation; `done`: it has ended by itself. */
    class Voice(val id: Int, val text: String, val done: Boolean) : HostMessage
    class Answer(val id: Int, val result: Result<Json>) : HostMessage

    companion object {
        fun read(m: Json): HostMessage? = when (m["t"].string) {
            "locked" -> Locked(HostInfo(m["host"]), m["why"].string)
            "ready" -> Ready(m["ticket"].string ?: "", HostInfo(m["host"]), m["device"]["name"].string ?: "This phone", m["sessions"].array.mapNotNull(SessionSummary::read))
            "sessions" -> Sessions(m["sessions"].array.mapNotNull(SessionSummary::read))
            "s" -> m["sid"].string?.let { sid -> SessionChange.read(m["m"])?.let { Session(sid, it) } }
            "gone" -> Gone(m["sid"].string ?: "")
            "voice" -> Voice(m["id"].int ?: 0, m["text"].string ?: "", m["done"].bool)
            "res" -> Answer(m["id"].int ?: 0, if (m["ok"].bool) Result.success(m["r"]) else Result.failure(Failure(m["error"].string ?: "Something went wrong.")))
            else -> null
        }
    }
}
