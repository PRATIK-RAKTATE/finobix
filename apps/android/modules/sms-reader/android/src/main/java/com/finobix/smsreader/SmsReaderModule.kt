package com.finobix.smsreader

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Telephony
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

private const val EVENT_SMS_RECEIVED = "onSmsReceived"

/** Personal numbers (+91..., 98xxxxxxxx). Their messages stay in this module unless they are clearly a bank alert. */
private val PHONE_NUMBER = Regex("^\\+?[0-9][0-9 -]*$")

/*
 * Some banks occasionally send alerts from a plain mobile number. Such a message passes
 * only if it has a masked account number, "debited"/"credited", a rupee amount and the
 * word "bank" (or IPPB). JS then also requires a known bank name
 * (packages/parsers looksLikeBankAlertFromPhone). Personal chats never pass.
 */
private val MASKED_ACCOUNT = Regex("\\b(?:a/c|acct|account)\\s*(?:no\\.?)?\\s*[x*]+\\s*\\d{3,6}\\b", RegexOption.IGNORE_CASE)
private val DEBIT_CREDIT = Regex("\\b(?:debited|credited)\\b", RegexOption.IGNORE_CASE)
private val RUPEE_AMOUNT = Regex("(?:rs\\.?|inr|\u20B9)\\s*[\\d,]+", RegexOption.IGNORE_CASE)
private val BANK_WORD = Regex("\\bbank\\b|\\bippb\\b", RegexOption.IGNORE_CASE)

private fun isBankAlertFromPhone(body: String): Boolean =
  MASKED_ACCOUNT.containsMatchIn(body) && DEBIT_CREDIT.containsMatchIn(body) &&
    RUPEE_AMOUNT.containsMatchIn(body) && BANK_WORD.containsMatchIn(body)

/** True if this message may leave the native module. */
private fun allowed(address: String, body: String): Boolean =
  !PHONE_NUMBER.matches(address) || isBankAlertFromPhone(body)

class SmsPermissionException :
  CodedException("ERR_SMS_PERMISSION", "READ_SMS permission has not been granted", null)

/**
 * Reads bank / card SMS from the device inbox and reports new ones while the
 * app is running. Messages from personal phone numbers are filtered out here,
 * before anything reaches JavaScript.
 */
class SmsReaderModule : Module() {
  private var receiver: BroadcastReceiver? = null

  private val context: Context
    get() = requireNotNull(appContext.reactContext) { "React context is not available" }

  override fun definition() = ModuleDefinition {
    Name("SmsReader")

    Events(EVENT_SMS_RECEIVED)

    Function("hasPermission") {
      hasPermission(Manifest.permission.READ_SMS)
    }

    /**
     * Inbox messages received after [sinceMillis], newest first (or oldest
     * first when [oldestFirst]), at most [limit]. Runs on a background thread.
     */
    AsyncFunction("getMessages") { sinceMillis: Double, limit: Int, oldestFirst: Boolean ->
      if (!hasPermission(Manifest.permission.READ_SMS)) throw SmsPermissionException()
      readInbox(sinceMillis.toLong(), limit, oldestFirst)
    }

    AsyncFunction("getPage") { date: Double, id: String, end: Double, limit: Int ->
      if (!hasPermission(Manifest.permission.READ_SMS)) throw SmsPermissionException()
      readInbox(date.toLong(), limit, true, id, end.toLong())
    }

    OnStartObserving(EVENT_SMS_RECEIVED) {
      registerReceiver()
    }

    OnStopObserving(EVENT_SMS_RECEIVED) {
      unregisterReceiver()
    }

    OnDestroy {
      unregisterReceiver()
    }
  }

  private fun hasPermission(permission: String): Boolean =
    context.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED

  private fun readInbox(sinceMillis: Long, limit: Int, oldestFirst: Boolean, afterId: String? = null, end: Long = Long.MAX_VALUE): List<Map<String, Any>> {
    val messages = mutableListOf<Map<String, Any>>()
    val projection = arrayOf(
      Telephony.Sms._ID,
      Telephony.Sms.ADDRESS,
      Telephony.Sms.BODY,
      Telephony.Sms.DATE,
    )
    context.contentResolver.query(
      Telephony.Sms.Inbox.CONTENT_URI,
      projection,
      if (afterId == null) "date > ?" else "(date > ? OR (date = ? AND _id > ?)) AND date <= ?",
      if (afterId == null) arrayOf(sinceMillis.toString()) else arrayOf(sinceMillis.toString(), sinceMillis.toString(), afterId, end.toString()),
      if (oldestFirst) "date ASC, _id ASC" else "date DESC, _id DESC",
    )?.use { cursor ->
      val idCol = cursor.getColumnIndexOrThrow(Telephony.Sms._ID)
      val addressCol = cursor.getColumnIndexOrThrow(Telephony.Sms.ADDRESS)
      val bodyCol = cursor.getColumnIndexOrThrow(Telephony.Sms.BODY)
      val dateCol = cursor.getColumnIndexOrThrow(Telephony.Sms.DATE)
      while (cursor.moveToNext() && messages.size < limit) {
        val address = cursor.getString(addressCol) ?: continue
        val body = cursor.getString(bodyCol) ?: ""
        if (!allowed(address, body)) continue
        messages.add(
          mapOf(
            "id" to cursor.getLong(idCol).toString(),
            "address" to address,
            "body" to body,
            "date" to cursor.getLong(dateCol).toDouble(),
          ),
        )
      }
    } ?: error("SMS inbox unavailable")
    return messages
  }

  private fun registerReceiver() {
    if (receiver != null || !hasPermission(Manifest.permission.RECEIVE_SMS)) return
    val smsReceiver = object : BroadcastReceiver() {
      override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
        val parts = Telephony.Sms.Intents.getMessagesFromIntent(intent) ?: return
        if (parts.isEmpty()) return
        val address = parts[0].displayOriginatingAddress ?: return
        // A long SMS arrives as several parts; join them back into one message.
        val body = parts.joinToString("") { it.displayMessageBody ?: "" }
        if (!allowed(address, body)) return
        val date = parts[0].timestampMillis
        sendEvent(
          EVENT_SMS_RECEIVED,
          mapOf(
            "id" to "live:$address:$date",
            "address" to address,
            "body" to body,
            "date" to date.toDouble(),
          ),
        )
      }
    }
    val filter = IntentFilter(Telephony.Sms.Intents.SMS_RECEIVED_ACTION)
    // Only the system (holder of BROADCAST_SMS) may deliver to this receiver.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      context.registerReceiver(smsReceiver, filter, Manifest.permission.BROADCAST_SMS, null, Context.RECEIVER_EXPORTED)
    } else {
      context.registerReceiver(smsReceiver, filter, Manifest.permission.BROADCAST_SMS, null)
    }
    receiver = smsReceiver
  }

  private fun unregisterReceiver() {
    receiver?.let {
      runCatching { context.unregisterReceiver(it) }
    }
    receiver = null
  }
}
