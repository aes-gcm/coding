// coding for Android: a chat with a model of one's own choice, and the coding sessions of one's computers.
package io.github.aes_gcm.coding

import android.app.Application
import android.content.Context
import io.github.aes_gcm.coding.core.Phone

class App : Application() {
    val phone by lazy { Phone(this) }

    companion object { fun phone(c: Context): Phone = (c.applicationContext as App).phone }
}
