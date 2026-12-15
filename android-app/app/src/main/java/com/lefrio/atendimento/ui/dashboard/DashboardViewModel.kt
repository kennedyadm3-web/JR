package com.lefrio.atendimento.ui.dashboard

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.lefrio.atendimento.data.local.AppDatabase
import com.lefrio.atendimento.data.local.entity.ServiceOrderEntity
import com.lefrio.atendimento.data.repository.ServiceOrderRepository
import com.lefrio.atendimento.data.sync.FirebaseSyncManager
import com.lefrio.atendimento.data.sync.SyncWorker
import com.lefrio.atendimento.util.DateTimeUtils
import com.lefrio.atendimento.util.NetworkMonitor
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch

data class DashboardUiState(
    val orders: List<ServiceOrderEntity> = emptyList(),
    val filteredOrders: List<ServiceOrderEntity> = emptyList(),
    val progressMap: Map<String, Pair<Int, Int>> = emptyMap(),
    val selectedFilter: String = "TODAS", // "TODAS", "PREVENTIVAS", "ORDENS", "aberta", "finalizada"
    val searchQuery: String = "",
    val isOnline: Boolean = true,
    val pendingSyncCount: Int = 0,
    val quarantinedSyncCount: Int = 0,
    val totalVisitsCount: Int = 0,
    val preventiveCount: Int = 0,
    val correctiveCount: Int = 0,
    val openCount: Int = 0,
    val inProgressCount: Int = 0,
    val completedCount: Int = 0,
    val isLoading: Boolean = false,
    val isSyncing: Boolean = false,
    val syncMessage: String? = null,
    val todayDate: String = DateTimeUtils.getTodayIsoDate(),
    val minRetentionDate: String = DateTimeUtils.getMinOfflineRetentionDate(),
    val selectedDate: String = DateTimeUtils.getTodayIsoDate(),
    val effectiveRouteDate: String = DateTimeUtils.getTodayIsoDate(),
    val isCustomDateSelected: Boolean = false,
    val isSelectedDateOutOfRetentionWindow: Boolean = false,
    val isSelectedDateFuture: Boolean = false,
    val offlineDatesCountMap: Map<String, Int> = emptyMap(),
    val offlinePendingCountByDate: Map<String, Int> = emptyMap(),
    val lastOfflineCacheSyncAt: Long = 0L
)

private data class FilteredDashboardResult(
    val visibleOrders: List<ServiceOrderEntity>,
    val effectiveRouteDate: String,
    val todayDate: String,
    val minRetentionDate: String,
    val selectedDate: String,
    val isCustomDateSelected: Boolean,
    val isExpiredDate: Boolean,
    val isFutureDate: Boolean,
    val offlineDatesCountMap: Map<String, Int>,
    val offlinePendingCountByDate: Map<String, Int>
)

/**
 * ViewModel do Painel de Roteiro (Modelo Híbrido Inteligente com Histórico Offline de 5 Dias).
 * - Sem listeners contínuos em tempo real no Firestore (elimina loop de eco e consumo constante de 4G).
 * - Mantém localmente no Room todos os atendimentos da janela de 5 dias [hoje-5 .. hoje] para operação 100% offline.
 * - Impõe estritamente o limite máximo de 5 dias anteriores na visualização pelo calendário.
 */
class DashboardViewModel(application: Application) : AndroidViewModel(application) {

    private val repository = ServiceOrderRepository(application)
    private val networkMonitor = NetworkMonitor(application)
    private val db = AppDatabase.getInstance(application)

    private val _uiState = MutableStateFlow(
        DashboardUiState(lastOfflineCacheSyncAt = repository.getLastOfflineCacheSyncTimestamp())
    )
    val uiState: StateFlow<DashboardUiState> = _uiState.asStateFlow()

    private var currentTechName: String = ""
    private var currentTechId: String = ""
    private val selectedTechFlow = MutableStateFlow(Pair("", ""))
    private val selectedDateFlow = MutableStateFlow<String?>(null)

    init {
        // Observa conectividade apenas para refletir status visual na barra superior.
        viewModelScope.launch {
            networkMonitor.isOnline.collect { online ->
                _uiState.update { it.copy(isOnline = online) }
            }
        }

        // Observa tarefas ativas pendentes na fila de sincronização
        viewModelScope.launch {
            db.syncQueueDao().getPendingTasksCountFlow().collect { count ->
                _uiState.update { it.copy(pendingSyncCount = count) }
            }
        }

        // Observa tarefas em quarentena (falha persistente após 5 retentativas)
        viewModelScope.launch {
            db.syncQueueDao().getQuarantinedTasksCountFlow().collect { count ->
                _uiState.update { it.copy(quarantinedSyncCount = count) }
            }
        }

        // Observa progresso do checklist por O.S. (máquinas atendidas)
        viewModelScope.launch {
            repository.getAllOrdersProgress().collect { progressList ->
                val map = progressList.associate { it.orderId to Pair(it.completedCount, it.totalCount) }
                _uiState.update { it.copy(progressMap = map) }
            }
        }

        // Observa Ordens e Atendimentos do banco local Room combinados com o técnico ativo e a data escolhida no calendário
        viewModelScope.launch {
            combine(
                repository.getAllOrders(),
                selectedTechFlow,
                selectedDateFlow
            ) { rawList, (techName, techId), requestedDate ->
                val todayDate = DateTimeUtils.getTodayIsoDate()
                filterOrdersForTechAndDate(rawList, techName, techId, todayDate, requestedDate)
            }.collect { result ->
                val list = result.visibleOrders
                val prev = list.count { it.type.contains("PREVENTIVA", ignoreCase = true) || it.id.startsWith("PREV_") }
                val corr = list.count { it.type.contains("ORDEM", ignoreCase = true) || it.type.contains("CORRETIVA", ignoreCase = true) }
                val open = list.count { it.status == "aberta" }
                val progress = list.count { it.status == "em_andamento" }
                val completed = list.count { it.status == "finalizada" }

                _uiState.update { state ->
                    val filtered = applyFilterAndSearch(list, state.selectedFilter, state.searchQuery)
                    state.copy(
                        orders = list,
                        filteredOrders = filtered,
                        totalVisitsCount = list.size,
                        preventiveCount = prev,
                        correctiveCount = corr,
                        openCount = open,
                        inProgressCount = progress,
                        completedCount = completed,
                        todayDate = result.todayDate,
                        minRetentionDate = result.minRetentionDate,
                        selectedDate = result.selectedDate,
                        effectiveRouteDate = result.effectiveRouteDate,
                        isCustomDateSelected = result.isCustomDateSelected,
                        isSelectedDateOutOfRetentionWindow = result.isExpiredDate,
                        isSelectedDateFuture = result.isFutureDate,
                        offlineDatesCountMap = result.offlineDatesCountMap,
                        offlinePendingCountByDate = result.offlinePendingCountByDate,
                        lastOfflineCacheSyncAt = repository.getLastOfflineCacheSyncTimestamp(),
                        isLoading = false
                    )
                }
            }
        }
    }

    private fun filterOrdersForTechAndDate(
        allOrders: List<ServiceOrderEntity>,
        rawTechName: String,
        rawTechId: String,
        todayDate: String,
        requestedDateRaw: String?
    ): FilteredDashboardResult {
        val techName = rawTechName.trim().uppercase()
        val techId = rawTechId.trim().uppercase()
        val techOrders = if (techName.isBlank() && techId.isBlank()) {
            allOrders
        } else {
            allOrders.filter { o ->
                val t1 = o.technician1.trim().uppercase()
                val t2 = (o.technician2 ?: "").trim().uppercase()
                (techName.isNotBlank() && (t1.contains(techName) || techName.contains(t1) || (t2.isNotBlank() && (t2.contains(techName) || techName.contains(t2))))) ||
                (techId.isNotBlank() && (t1 == techId || t2 == techId))
            }
        }

        val retentionDates = DateTimeUtils.getOfflineRetentionDates(todayDate)
        val minPastDate = retentionDates.last()

        // Contagem por data dentro da janela segura de 5 dias (para badges discretos no calendário offline)
        val countsByDate = LinkedHashMap<String, Int>()
        val pendingByDate = LinkedHashMap<String, Int>()
        for (isoDay in retentionDates) {
            val dayOrders = techOrders.filter { (it.plannedDate ?: "").trim().take(10) == isoDay }
            countsByDate[isoDay] = dayOrders.size
            pendingByDate[isoDay] = dayOrders.count { it.status != "finalizada" }
        }

        val selectedDate = requestedDateRaw?.trim()?.take(10)
            ?.takeIf { DateTimeUtils.isIsoDate(it) }
            ?: todayDate
        val isCustomDate = requestedDateRaw != null && selectedDate != todayDate
        val isExpiredDate = selectedDate < minPastDate
        val isFutureDate = selectedDate > todayDate

        // REGRA ESTRITA DE 5 DIAS:
        // Se a data escolhida ultrapassar 5 dias anteriores a hoje (ou for futura), NUNCA exibe endereços.
        if (isExpiredDate || isFutureDate) {
            return FilteredDashboardResult(
                visibleOrders = emptyList(),
                effectiveRouteDate = selectedDate,
                todayDate = todayDate,
                minRetentionDate = minPastDate,
                selectedDate = selectedDate,
                isCustomDateSelected = true,
                isExpiredDate = isExpiredDate,
                isFutureDate = isFutureDate,
                offlineDatesCountMap = countsByDate,
                offlinePendingCountByDate = pendingByDate
            )
        }

        // MODO DATA ANTERIOR ESCOLHIDA NO CALENDÁRIO (dentro da janela válida [hoje-5 .. hoje-1]):
        // Exibe estritamente os endereços (preventivas e O.S.) salvos offline para aquela data escolhida.
        if (isCustomDate) {
            val dateOrders = techOrders.filter { o ->
                val pDate = (o.plannedDate ?: "").trim().take(10)
                pDate == selectedDate
            }.sortedWith(
                compareBy<ServiceOrderEntity>(
                    { it.status == "finalizada" },
                    { !(it.id.startsWith("PREV_") || it.type.contains("PREVENTIVA", ignoreCase = true)) },
                    { it.clientName.uppercase() }
                )
            )

            return FilteredDashboardResult(
                visibleOrders = dateOrders,
                effectiveRouteDate = selectedDate,
                todayDate = todayDate,
                minRetentionDate = minPastDate,
                selectedDate = selectedDate,
                isCustomDateSelected = true,
                isExpiredDate = false,
                isFutureDate = false,
                offlineDatesCountMap = countsByDate,
                offlinePendingCountByDate = pendingByDate
            )
        }

        // MODO PADRÃO (HOJE):
        // Separa preventivas e ordens de serviço corretivas
        val (preventives, nonPreventives) = techOrders.partition {
            it.id.startsWith("PREV_") || it.type.contains("PREVENTIVA", ignoreCase = true)
        }

        // 1. Preventivas: NUNCA mostrar datas futuras (> todayDate) nem fora da janela de 5 dias (< minPastDate).
        // Se houver agendadas para hoje, exibe hoje; senão, exibe a última data agendada dentro dos últimos 5 dias.
        val eligiblePreventives = preventives.filter { o ->
            val pDate = (o.plannedDate ?: "").trim().take(10)
            DateTimeUtils.isIsoDate(pDate) && pDate <= todayDate && pDate >= minPastDate
        }

        val syncedDatesDesc = eligiblePreventives
            .map { (it.plannedDate ?: "").trim().take(10) }
            .distinct()
            .sortedDescending()

        val activePreventiveDate: String? = when {
            syncedDatesDesc.contains(todayDate) -> todayDate
            else -> syncedDatesDesc.firstOrNull { it < todayDate && it >= minPastDate }
        }

        val visiblePreventives = eligiblePreventives.filter { o ->
            val pDate = (o.plannedDate ?: "").trim().take(10)
            if (activePreventiveDate != null) {
                pDate == activePreventiveDate
            } else {
                false
            }
        }

        // 2. Ordens de Serviço (corretivas):
        // Exibe O.S. em aberto/em andamento (não futuras) + O.S. de hoje (finalizadas de dias anteriores ficam acessíveis no calendário).
        val visibleNonPreventives = nonPreventives.filter { o ->
            val pDate = (o.plannedDate ?: "").trim().take(10)
            val isFuture = DateTimeUtils.isIsoDate(pDate) && pDate > todayDate
            if (isFuture) return@filter false
            val isActiveOpen = o.status == "aberta" || o.status == "em_andamento"
            isActiveOpen || !o.isSyncedWithServer || pDate == todayDate || !DateTimeUtils.isIsoDate(pDate)
        }

        val combined = visiblePreventives + visibleNonPreventives
        return FilteredDashboardResult(
            visibleOrders = combined,
            effectiveRouteDate = activePreventiveDate ?: todayDate,
            todayDate = todayDate,
            minRetentionDate = minPastDate,
            selectedDate = todayDate,
            isCustomDateSelected = false,
            isExpiredDate = false,
            isFutureDate = false,
            offlineDatesCountMap = countsByDate,
            offlinePendingCountByDate = pendingByDate
        )
    }

    /**
     * Seleciona uma data no calendário discreto (operação 100% offline-first a partir do Room).
     * Se a data for mais antiga que 5 dias, a UI exibirá o aviso de expiração sem mostrar endereços.
     */
    fun selectDate(isoDate: String) {
        val clean = isoDate.trim().take(10)
        if (!DateTimeUtils.isIsoDate(clean)) return
        val today = DateTimeUtils.getTodayIsoDate()
        selectedDateFlow.value = if (clean == today) null else clean
    }

    /**
     * Retorna imediatamente para o roteiro de hoje.
     */
    fun resetToToday() {
        selectedDateFlow.value = null
    }

    /**
     * Inicializa o itinerário e garante limpeza automática de registros expirados (> 5 dias)
     * mesmo sem internet, preservando todos os atendimentos dos últimos 5 dias no aparelho.
     */
    fun loadItineraryForTechnician(techName: String, techId: String) {
        currentTechName = techName
        currentTechId = techId
        selectedTechFlow.value = Pair(techName, techId)
        viewModelScope.launch {
            val todayDate = DateTimeUtils.getTodayIsoDate()
            _uiState.update { it.copy(isLoading = true, todayDate = todayDate) }
            repository.pruneExpiredOfflineCache(todayDate)
            repository.syncDailyItinerary(
                technicianName = techName,
                technicianId = techId,
                targetDate = todayDate,
                forceRefresh = false
            )
            _uiState.update {
                it.copy(
                    isLoading = false,
                    lastOfflineCacheSyncAt = repository.getLastOfflineCacheSyncTimestamp()
                )
            }
        }
    }

    fun setFilter(filter: String) {
        _uiState.update { state ->
            val filtered = applyFilterAndSearch(state.orders, filter, state.searchQuery)
            state.copy(selectedFilter = filter, filteredOrders = filtered)
        }
    }

    fun setSearchQuery(query: String) {
        _uiState.update { state ->
            val filtered = applyFilterAndSearch(state.orders, state.selectedFilter, query)
            state.copy(searchQuery = query, filteredOrders = filtered)
        }
    }

    /**
     * Sincronização manual (botão Atualizar / Enviar Agora):
     * - Envia pendências locais (inclusive reativando quarentena).
     * - Atualiza toda a janela offline de 5 dias [hoje-5 .. hoje] no Room.
     */
    fun forceSync() {
        viewModelScope.launch {
            if (!NetworkMonitor.hasValidatedInternet(getApplication())) {
                _uiState.update {
                    it.copy(
                        isLoading = false,
                        isSyncing = false,
                        syncMessage = "Sem internet estável no momento. Os endereços dos últimos 5 dias continuam salvos com segurança no aparelho para atendimento offline."
                    )
                }
                return@launch
            }

            _uiState.update { it.copy(isLoading = true, isSyncing = true, syncMessage = null) }

            // Reativa tarefas em quarentena quando o técnico solicita reenvio manual
            try {
                db.syncQueueDao().retryAllQuarantinedTasks()
            } catch (_: Exception) {}

            val syncManager = FirebaseSyncManager(getApplication())
            val syncedPending = try {
                syncManager.processPendingSyncQueue(ignoreBackoff = true)
            } catch (_: Exception) {
                0
            }

            var foundCount = 0
            if (currentTechName.isNotBlank()) {
                val todayDate = DateTimeUtils.getTodayIsoDate()
                foundCount = repository.syncDailyItinerary(
                    technicianName = currentTechName,
                    technicianId = currentTechId,
                    targetDate = todayDate,
                    forceRefresh = true
                )
            }
            val remainingPending = try {
                db.syncQueueDao().getPendingTasksCountSync()
            } catch (_: Exception) {
                0
            }
            val remainingQuarantined = try {
                db.syncQueueDao().getQuarantinedTasksCountSync()
            } catch (_: Exception) {
                0
            }
            if (remainingPending > 0) {
                SyncWorker.triggerImmediateSync(getApplication())
            }

            val msg = when {
                remainingQuarantined > 0 -> "$remainingQuarantined pendência(s) exigiu atenção no envio. Verifique sua conexão e toque em Reenviar."
                remainingPending > 0 -> "Conexão instável: $syncedPending enviado(s), $remainingPending pendência(s) protegida(s) no aparelho para nova tentativa automática."
                syncedPending > 0 -> "Sincronização concluída! $syncedPending pendência(s) enviada(s) e $foundCount atendimento(s) salvo(s) offline (últimos 5 dias)."
                foundCount > 0 -> "Roteiro atualizado! $foundCount atendimento(s) dos últimos 5 dias salvo(s) na memória offline."
                else -> "Sincronização concluída: Servidor verificado, nenhum atendimento encontrado nos últimos 5 dias."
            }
            _uiState.update {
                it.copy(
                    isLoading = false,
                    isSyncing = false,
                    syncMessage = msg,
                    lastOfflineCacheSyncAt = repository.getLastOfflineCacheSyncTimestamp()
                )
            }
        }
    }

    fun clearSyncMessage() {
        _uiState.update { it.copy(syncMessage = null) }
    }

    private fun applyFilterAndSearch(
        orders: List<ServiceOrderEntity>,
        filter: String,
        query: String
    ): List<ServiceOrderEntity> {
        return orders.filter { order ->
            val matchesFilter = when (filter) {
                "TODAS" -> true
                "PREVENTIVAS" -> order.type.contains("PREVENTIVA", ignoreCase = true) || order.id.startsWith("PREV_")
                "ORDENS" -> order.type.contains("ORDEM", ignoreCase = true) || order.type.contains("CORRETIVA", ignoreCase = true)
                "aberta" -> order.status == "aberta" || order.status == "em_andamento"
                "finalizada" -> order.status == "finalizada"
                else -> order.status.equals(filter, ignoreCase = true)
            }

            val q = query.trim().lowercase()
            val matchesSearch = q.isEmpty() ||
                    order.osNumber.lowercase().contains(q) ||
                    order.clientName.lowercase().contains(q) ||
                    order.addressStreet.lowercase().contains(q) ||
                    order.type.lowercase().contains(q)

            matchesFilter && matchesSearch
        }
    }
}
