package com.lefrio.atendimento.util

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone

object DateTimeUtils {

    /**
     * Prazo máximo (em dias anteriores a hoje) que os atendimentos permanecem
     * armazenados na memória offline do aparelho.
     */
    const val OFFLINE_RETENTION_DAYS = 5

    private val isoRegex = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    fun getTodayIsoDate(): String {
        return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
    }

    fun isIsoDate(value: String?): Boolean {
        if (value.isNullOrBlank()) return false
        return isoRegex.matches(value.trim())
    }

    fun subtractDays(isoDate: String, days: Int): String {
        return try {
            val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US)
            val parsed = sdf.parse(isoDate.take(10)) ?: Date()
            val cal = Calendar.getInstance().apply {
                time = parsed
                add(Calendar.DAY_OF_YEAR, -days)
            }
            sdf.format(cal.time)
        } catch (_: Exception) {
            isoDate.take(10)
        }
    }

    /**
     * Retorna a data mínima permitida na memória offline (hoje - 5 dias).
     */
    fun getMinOfflineRetentionDate(
        todayIso: String = getTodayIsoDate(),
        maxDaysBack: Int = OFFLINE_RETENTION_DAYS
    ): String {
        return subtractDays(todayIso, maxDaysBack)
    }

    /**
     * Retorna todas as datas ISO da janela offline segura: [hoje, hoje-1, ..., hoje-5].
     */
    fun getOfflineRetentionDates(
        todayIso: String = getTodayIsoDate(),
        maxDaysBack: Int = OFFLINE_RETENTION_DAYS
    ): List<String> {
        return (0..maxDaysBack).map { offset -> subtractDays(todayIso, offset) }
    }

    /**
     * Verifica se a data informada está dentro do limite seguro de retenção offline (hoje até 5 dias antes).
     */
    fun isWithinOfflineRetentionWindow(
        isoDate: String,
        todayIso: String = getTodayIsoDate(),
        maxDaysBack: Int = OFFLINE_RETENTION_DAYS
    ): Boolean {
        val clean = isoDate.trim().take(10)
        if (!isIsoDate(clean)) return false
        val minDate = getMinOfflineRetentionDate(todayIso, maxDaysBack)
        return clean >= minDate && clean <= todayIso
    }

    /**
     * Converte data ISO "yyyy-MM-dd" em timestamp UTC meia-noite para uso com DatePicker / Calendar.
     */
    fun isoDateToCalendar(isoDate: String): Calendar {
        val cal = Calendar.getInstance()
        try {
            val sdf = SimpleDateFormat("yyyy-MM-dd", Locale.US)
            val parsed = sdf.parse(isoDate.trim().take(10))
            if (parsed != null) {
                cal.time = parsed
            }
        } catch (_: Exception) {}
        return cal
    }

    /**
     * Formata data curta "dd/MM" para o botão discreto do calendário.
     */
    fun formatShortDate(dateStr: String?): String {
        if (dateStr.isNullOrBlank()) return ""
        val isoPart = dateStr.trim().take(10)
        if (isIsoDate(isoPart)) {
            val parts = isoPart.split("-")
            return "${parts[2]}/${parts[1]}"
        }
        return formatDisplayDate(dateStr).take(5)
    }

    /**
     * Formata rótulo amigável para chips rápidos do calendário (Hoje, Ontem, Seg 12/12).
     */
    fun formatFriendlyDayLabel(isoDate: String, todayIso: String = getTodayIsoDate()): String {
        val clean = isoDate.trim().take(10)
        if (clean == todayIso) return "Hoje"
        if (clean == subtractDays(todayIso, 1)) return "Ontem"
        return try {
            val cal = isoDateToCalendar(clean)
            val dayOfWeek = when (cal.get(Calendar.DAY_OF_WEEK)) {
                Calendar.SUNDAY -> "Dom"
                Calendar.MONDAY -> "Seg"
                Calendar.TUESDAY -> "Ter"
                Calendar.WEDNESDAY -> "Qua"
                Calendar.THURSDAY -> "Qui"
                Calendar.FRIDAY -> "Sex"
                Calendar.SATURDAY -> "Sáb"
                else -> ""
            }
            "$dayOfWeek ${formatShortDate(clean)}"
        } catch (_: Exception) {
            formatShortDate(clean)
        }
    }

    /**
     * Formata data e hora para exibição amigável: "24/10/2026 às 18:45"
     */
    fun formatDisplayDateTime(dateStr: String?): String {
        if (dateStr.isNullOrBlank()) return ""
        if (dateStr.contains("/") && dateStr.contains(":")) {
            return dateStr
        }
        val date = parseFlexible(dateStr) ?: return dateStr
        return SimpleDateFormat("dd/MM/yyyy 'às' HH:mm", Locale.getDefault()).format(date)
    }

    /**
     * Formata apenas a data: "22/11/2026"
     */
    fun formatDisplayDate(dateStr: String?): String {
        if (dateStr.isNullOrBlank()) return ""
        val trimmed = dateStr.trim()
        if (trimmed.length == 10 && trimmed[2] == '/' && trimmed[5] == '/') {
            return trimmed
        }
        val isoPart = trimmed.take(10)
        if (isoPart.length == 10 && isoPart[4] == '-' && isoPart[7] == '-') {
            val parts = isoPart.split("-")
            if (parts.size == 3) {
                return "${parts[2]}/${parts[1]}/${parts[0]}"
            }
        }
        val date = parseFlexible(trimmed) ?: return trimmed
        return SimpleDateFormat("dd/MM/yyyy", Locale.getDefault()).format(date)
    }

    /**
     * Formata apenas a hora e minutos: "18:45"
     */
    fun formatDisplayTime(dateStr: String?): String {
        if (dateStr.isNullOrBlank()) return ""
        val date = parseFlexible(dateStr)
        if (date != null) {
            return SimpleDateFormat("HH:mm", Locale.getDefault()).format(date)
        }
        if (dateStr.contains(":")) {
            val parts = dateStr.trim().split(" ")
            val timePart = parts.find { it.contains(":") } ?: ""
            return timePart.take(5)
        }
        return dateStr
    }

    /**
     * Formata data e hora com segundos: "18:45:32 (24/10/2026)"
     */
    fun formatDetailedTimestamp(dateStr: String?): String {
        if (dateStr.isNullOrBlank()) return ""
        val date = parseFlexible(dateStr)
        if (date != null) {
            val time = SimpleDateFormat("HH:mm:ss", Locale.getDefault()).format(date)
            val d = SimpleDateFormat("dd/MM/yyyy", Locale.getDefault()).format(date)
            return "$time ($d)"
        }
        return dateStr
    }

    private fun parseFlexible(raw: String): Date? {
        val trimmed = raw.trim()
        val patterns = listOf(
            "yyyy-MM-dd'T'HH:mm:ss.SSS'Z'",
            "yyyy-MM-dd'T'HH:mm:ss'Z'",
            "yyyy-MM-dd'T'HH:mm:ss",
            "yyyy-MM-dd HH:mm:ss",
            "dd/MM/yyyy HH:mm:ss",
            "dd/MM/yyyy HH:mm",
            "yyyy-MM-dd"
        )
        for (pattern in patterns) {
            try {
                val sdf = SimpleDateFormat(pattern, Locale.getDefault())
                if (pattern.endsWith("'Z'")) {
                    sdf.timeZone = TimeZone.getTimeZone("UTC")
                }
                val d = sdf.parse(trimmed)
                if (d != null) return d
            } catch (_: Exception) {}
        }
        return null
    }
}
