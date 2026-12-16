package com.jarvis.phone

/** Android's no-rationale result can mean a blocked permission OR a dismissed dialog. */
internal fun microphonePermissionSummary(granted: Boolean, mayBeBlocked: Boolean): String = when {
    granted -> "Microphone permission granted."
    mayBeBlocked -> "اجازهٔ میکروفن داده نشد؛ ممکن است درخواست بسته یا مجوز مسدود شده باشد. در صورت مسدود بودن، آن را در تنظیمات Android فعال کنید. Microphone permission may be blocked or the dialog dismissed; check Android settings."
    else -> "اجازهٔ میکروفن داده نشد؛ برای ضبط دوباره تلاش کنید. Microphone permission was not granted; try again."
}
