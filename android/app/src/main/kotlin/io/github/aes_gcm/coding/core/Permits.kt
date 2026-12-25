// What Android lets the user decide: the microphone, the calendar, Health Connect and so on. Asked before the first use of each.
package io.github.aes_gcm.coding.core

import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.health.connect.client.PermissionController
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

class Permits(private val phone: Phone) {
    private var usual: ActivityResultLauncher<Array<String>>? = null
    private var health: ActivityResultLauncher<Set<String>>? = null
    private var answer: CompletableDeferred<Set<String>>? = null
    /** One panel at a time. */
    private val one = Mutex()

    /** Before the activity is started. */
    fun belongTo(a: ComponentActivity) {
        usual = a.registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { r -> answer?.complete(r.filterValues { it }.keys) }
        health = a.registerForActivityResult(PermissionController.createRequestPermissionResultContract()) { answer?.complete(it) }
    }

    /** The screen is gone, and with it whatever was asked. */
    fun leave() {
        usual = null
        health = null
        answer?.complete(emptySet())
    }

    fun has(p: String) = ContextCompat.checkSelfPermission(phone.context, p) == PackageManager.PERMISSION_GRANTED

    /** True: at least one of them is allowed. */
    suspend fun ask(vararg p: String): Boolean {
        if (p.any(::has)) return true
        one.withLock {
            val l = usual ?: return false
            val a = CompletableDeferred<Set<String>>()
            answer = a
            l.launch(arrayOf(*p))
            a.await()
        }
        return p.any(::has)
    }

    suspend fun askHealth(p: Set<String>) = one.withLock {
        val l = health ?: return@withLock
        val a = CompletableDeferred<Set<String>>()
        answer = a
        l.launch(p)
        a.await()
        Unit
    }

    /** Since Android 17 an app has to ask before it talks to the own network. True: it may, or the address is not there. */
    suspend fun network(address: String): Boolean {
        val h = hostOf(if ("://" in address) address else "https://$address") ?: return true
        if (Build.VERSION.SDK_INT < 37 || !Http.atHome(h) || h == "localhost" || h.startsWith("127.") || h == "[::1]") return true
        return ask("android.permission.ACCESS_LOCAL_NETWORK")
    }
}
