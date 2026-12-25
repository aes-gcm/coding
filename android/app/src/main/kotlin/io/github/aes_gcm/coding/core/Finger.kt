// The keys in the Android Keystore, and the question for a finger, a face or the code of the phone.
package io.github.aes_gcm.coding.core

import android.app.Activity
import android.app.KeyguardManager
import android.content.Context
import android.content.pm.PackageManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import android.hardware.biometrics.BiometricPrompt
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.suspendCancellableCoroutine
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.ProviderException
import java.security.Signature
import java.security.spec.ECGenParameterSpec
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

private const val STORE = "AndroidKeyStore"
private fun store() = KeyStore.getInstance(STORE).apply { load(null) }

/** Files of this app, closed with a key that cannot be read out of this phone. */
class PhoneSeal(private val name: String = "files") : Seal {
    override val there: Boolean get() = store().containsAlias(name)

    private fun key(): SecretKey = store().getKey(name, null) as SecretKey? ?: KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).run {
        init(KeyGenParameterSpec.Builder(name, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        generateKey()
    }

    override fun close(plain: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.ENCRYPT_MODE, key())
        iv + doFinal(plain)
    }

    override fun open(closed: ByteArray): ByteArray = Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, closed, 0, 12))
        doFinal(closed, 12, closed.size - 12)
    }
}

class PhoneSigner(private val context: Context, private val screen: () -> Activity?) : Signer {
    override fun forget() { store().deleteEntry(NAME) }

    override fun make() {
        if (!context.getSystemService(KeyguardManager::class.java).isDeviceSecure) throw Failure("Set a screen lock on this phone first: Settings of Android, Security.")
        fun make(box: Boolean) = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE).run {
            initialize(
                KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256)
                    // Before every use, and gone when the lock of the screen is turned off.
                    .setUserAuthenticationRequired(true).setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG or KeyProperties.AUTH_DEVICE_CREDENTIAL)
                    .setIsStrongBoxBacked(box).build(),
            )
            generateKeyPair()
        }
        // Some phones say that they have such a chip, and refuse all the same.
        val box = context.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)
        try { make(box) } catch (e: ProviderException) { if (box || e is StrongBoxUnavailableException) make(false) else throw e }
    }

    override fun public(): ByteArray? = store().getCertificate(NAME)?.publicKey?.encoded

    override suspend fun sign(title: String, data: ByteArray): ByteArray {
        val gone = "The key of this phone is gone: Android drops it when the screen lock is turned off. Remove the computer here and link it again."
        val s = Signature.getInstance("SHA256withECDSA")
        try { s.initSign(store().getKey(NAME, null) as PrivateKey? ?: throw Failure(gone)) } catch (_: KeyPermanentlyInvalidatedException) { throw Failure(gone) }
        val on = screen() ?: throw Cancelled()
        return suspendCancellableCoroutine { c ->
            val stop = CancellationSignal()
            c.invokeOnCancellation { stop.cancel() }
            BiometricPrompt.Builder(on).setTitle(title).setAllowedAuthenticators(BIOMETRIC_STRONG or DEVICE_CREDENTIAL).setConfirmationRequired(false).build()
                .authenticate(BiometricPrompt.CryptoObject(s), stop, Dispatchers.IO.asExecutor(), object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(r: BiometricPrompt.AuthenticationResult) {
                        if (!c.isActive) return
                        try {
                            val signature = (r.cryptoObject?.signature ?: s).run { update(data); sign() }
                            c.resume(signature)
                        } catch (e: Exception) { c.resumeWithException(Failure("The key of this phone could not be used. ${e.words}")) }
                    }

                    override fun onAuthenticationError(code: Int, text: CharSequence?) {
                        if (!c.isActive) return
                        val left = code in setOf(BiometricPrompt.BIOMETRIC_ERROR_USER_CANCELED, BiometricPrompt.BIOMETRIC_ERROR_CANCELED, 13 /* the button that says no */)
                        c.resumeWithException(if (left) Cancelled() else Failure(text?.toString() ?: "This phone could not make sure that it is you."))
                    }
                })
        }
    }

    private companion object { const val NAME = "unlock" }
}
