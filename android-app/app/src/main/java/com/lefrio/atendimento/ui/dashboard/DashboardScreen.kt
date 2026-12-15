package com.lefrio.atendimento.ui.dashboard

import android.widget.Toast
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.window.Dialog
import com.lefrio.atendimento.data.auth.TechnicianUser
import com.lefrio.atendimento.ui.dashboard.components.ServiceOrderCard
import com.lefrio.atendimento.ui.dashboard.components.SyncStatusBar
import com.lefrio.atendimento.ui.theme.BluePrimary
import com.lefrio.atendimento.ui.theme.TextPrimary
import com.lefrio.atendimento.ui.theme.TextSecondary
import com.lefrio.atendimento.util.DateTimeUtils
import java.util.Calendar
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun DashboardScreen(
    user: TechnicianUser,
    viewModel: DashboardViewModel,
    onMenuClick: () -> Unit = {},
    onOrderClick: (orderId: String) -> Unit,
    onNotificationsClick: () -> Unit,
    onProfileClick: () -> Unit,
    onLogoutClick: () -> Unit
) {
    val uiState by viewModel.uiState.collectAsState()
    val context = LocalContext.current
    val scrollBehavior = TopAppBarDefaults.enterAlwaysScrollBehavior()
    var showDatePickerDialog by remember { mutableStateOf(false) }

    // Animação de rotação contínua para o ícone de sincronização
    val infiniteTransition = rememberInfiniteTransition(label = "syncRotation")
    val rotationAngle by infiniteTransition.animateFloat(
        initialValue = 0f,
        targetValue = 360f,
        animationSpec = infiniteRepeatable(
            animation = tween(900, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "rotation"
    )

    // Exibe Toast ao concluir a varredura do servidor
    LaunchedEffect(uiState.syncMessage) {
        uiState.syncMessage?.let { msg ->
            Toast.makeText(context, msg, Toast.LENGTH_LONG).show()
            viewModel.clearSyncMessage()
        }
    }

    // Carrega e sincroniza o itinerário do dia para o técnico logado
    LaunchedEffect(user.uid, user.name) {
        viewModel.loadItineraryForTechnician(user.name, user.uid)
    }

    Scaffold(
        modifier = Modifier.nestedScroll(scrollBehavior.nestedScrollConnection),
        topBar = {
            TopAppBar(
                scrollBehavior = scrollBehavior,
                navigationIcon = {
                    IconButton(onClick = onMenuClick) {
                        Icon(
                            imageVector = Icons.Default.Menu,
                            contentDescription = "Menu Lateral",
                            tint = BluePrimary
                        )
                    }
                },
                title = {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.clickable { onProfileClick() }
                    ) {
                        Column {
                            Text(
                                text = "LeFrio Atendimento",
                                fontSize = 16.sp,
                                fontWeight = FontWeight.Black,
                                color = BluePrimary
                            )
                            Text(
                                text = "Técnico: ${user.name} ▾",
                                fontSize = 11.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = TextSecondary
                            )
                        }
                    }
                },
                actions = {
                    IconButton(onClick = onProfileClick) {
                        Icon(
                            imageVector = Icons.Default.AccountCircle,
                            contentDescription = "Meu Perfil",
                            tint = BluePrimary
                        )
                    }
                    IconButton(onClick = onNotificationsClick) {
                        Icon(
                            imageVector = Icons.Default.Notifications,
                            contentDescription = "Avisos e Notificações",
                            tint = BluePrimary
                        )
                    }
                    IconButton(
                        onClick = { viewModel.forceSync() },
                        enabled = !uiState.isSyncing
                    ) {
                        Icon(
                            imageVector = Icons.Default.Refresh,
                            contentDescription = "Sincronizar Roteiro",
                            tint = if (uiState.isSyncing) BluePrimary.copy(alpha = 0.6f) else BluePrimary,
                            modifier = if (uiState.isSyncing) Modifier.rotate(rotationAngle) else Modifier
                        )
                    }
                    IconButton(onClick = onLogoutClick) {
                        Icon(
                            imageVector = Icons.Default.ExitToApp,
                            contentDescription = "Trocar Usuário",
                            tint = Color(0xFFDC2626)
                        )
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.White)
            )
        },
        containerColor = Color(0xFFF8FAFC)
    ) { paddingValues ->
        val totalAddresses = uiState.totalVisitsCount
        val completedAddresses = uiState.completedCount
        val progressFraction = if (totalAddresses > 0) {
            (completedAddresses.toFloat() / totalAddresses.toFloat()).coerceIn(0f, 1f)
        } else {
            0f
        }
        val progressPercentageInt = (progressFraction * 100).toInt()

        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(paddingValues),
            contentPadding = PaddingValues(top = 2.dp, bottom = 28.dp)
        ) {
            // 1. Barra de Status de Conexão / Fila de Sync (Móvel no Scroll)
            item(key = "header_sync_bar") {
                SyncStatusBar(
                    isOnline = uiState.isOnline,
                    pendingTasksCount = uiState.pendingSyncCount,
                    quarantinedTasksCount = uiState.quarantinedSyncCount,
                    isSyncing = uiState.isSyncing,
                    onForceSyncClick = { viewModel.forceSync() }
                )
            }

            // 2. Painel de Resumo do Roteiro no formato PWA com 3 Informações (Móvel no Scroll)
            item(key = "header_summary_card") {
                Card(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 6.dp),
                    shape = RoundedCornerShape(18.dp),
                    colors = CardDefaults.cardColors(containerColor = Color.White),
                    elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp)
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.weight(1f)
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(36.dp)
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(
                                            if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFFFEE2E2)
                                            else if (uiState.isCustomDateSelected) Color(0xFFFEF3C7)
                                            else BluePrimary.copy(alpha = 0.12f)
                                        ),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = if (uiState.isCustomDateSelected) Icons.Default.History else Icons.Default.Route,
                                        contentDescription = null,
                                        tint = if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFFDC2626)
                                        else if (uiState.isCustomDateSelected) Color(0xFFB45309)
                                        else BluePrimary,
                                        modifier = Modifier.size(20.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(10.dp))
                                val isShowingFallbackDate = !uiState.isCustomDateSelected &&
                                    uiState.preventiveCount > 0 &&
                                    uiState.effectiveRouteDate.isNotBlank() &&
                                    uiState.effectiveRouteDate != uiState.todayDate
                                val formattedRouteDate = DateTimeUtils.formatDisplayDate(uiState.effectiveRouteDate)
                                val formattedSelectedDate = DateTimeUtils.formatDisplayDate(uiState.selectedDate)
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = when {
                                            uiState.isCustomDateSelected -> "Roteiro de $formattedSelectedDate"
                                            isShowingFallbackDate -> "Último Roteiro ($formattedRouteDate)"
                                            else -> "Roteiro Operacional de Hoje"
                                        },
                                        fontSize = 14.sp,
                                        fontWeight = FontWeight.Black,
                                        color = TextPrimary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                    Text(
                                        text = when {
                                            uiState.isSelectedDateOutOfRetentionWindow -> "Fora do prazo de 5 dias na memória local"
                                            uiState.isCustomDateSelected -> "Histórico offline • Memória segura (5 dias)"
                                            isShowingFallbackDate -> "Sem preventivas hoje • Último agendamento (5 dias)"
                                            else -> "Técnico escalado: ${user.name}"
                                        },
                                        fontSize = 11.sp,
                                        color = if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFFDC2626) else TextSecondary,
                                        fontWeight = FontWeight.Medium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.width(6.dp))

                            // Botão discreto de Calendário (para consultar datas anteriores até 5 dias offline)
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp)
                            ) {
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(
                                            if (uiState.isCustomDateSelected) BluePrimary.copy(alpha = 0.10f)
                                            else Color(0xFFF1F5F9)
                                        )
                                        .border(
                                            width = 1.dp,
                                            color = if (uiState.isCustomDateSelected) BluePrimary.copy(alpha = 0.35f) else Color(0xFFE2E8F0),
                                            shape = RoundedCornerShape(10.dp)
                                        )
                                        .clickable { showDatePickerDialog = true }
                                        .padding(horizontal = 8.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.CalendarMonth,
                                        contentDescription = "Escolher data anterior",
                                        tint = if (uiState.isCustomDateSelected) BluePrimary else TextSecondary,
                                        modifier = Modifier.size(15.dp)
                                    )
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text(
                                        text = if (uiState.isCustomDateSelected) {
                                            DateTimeUtils.formatShortDate(uiState.selectedDate)
                                        } else {
                                            "Hoje"
                                        },
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = if (uiState.isCustomDateSelected) BluePrimary else TextPrimary
                                    )
                                }

                                IconButton(
                                    onClick = { viewModel.forceSync() },
                                    modifier = Modifier.size(30.dp)
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.Sync,
                                        contentDescription = "Atualizar Roteiro",
                                        tint = BluePrimary,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                        }

                        // Faixa discreta de retorno rápido quando o técnico estiver visualizando uma data anterior
                        if (uiState.isCustomDateSelected) {
                            Spacer(modifier = Modifier.height(10.dp))
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .clip(RoundedCornerShape(10.dp))
                                    .background(
                                        if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFFFEF2F2)
                                        else Color(0xFFEFF6FF)
                                    )
                                    .border(
                                        1.dp,
                                        if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFFFECACA)
                                        else Color(0xFFBFDBFE),
                                        RoundedCornerShape(10.dp)
                                    )
                                    .padding(horizontal = 10.dp, vertical = 7.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    modifier = Modifier.weight(1f)
                                ) {
                                    Icon(
                                        imageVector = if (uiState.isSelectedDateOutOfRetentionWindow) Icons.Default.Info else Icons.Default.OfflinePin,
                                        contentDescription = null,
                                        tint = if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFFDC2626) else BluePrimary,
                                        modifier = Modifier.size(15.dp)
                                    )
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(
                                        text = if (uiState.isSelectedDateOutOfRetentionWindow) {
                                            "Exibição bloqueada (> 5 dias)"
                                        } else {
                                            "Data anterior salva offline no aparelho"
                                        },
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        color = if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFF991B1B) else Color(0xFF1E40AF),
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                                Spacer(modifier = Modifier.width(8.dp))
                                Text(
                                    text = "Voltar p/ hoje",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Black,
                                    color = BluePrimary,
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(6.dp))
                                        .clickable { viewModel.resetToToday() }
                                        .padding(horizontal = 6.dp, vertical = 2.dp)
                                )
                            }
                        }

                        Spacer(modifier = Modifier.height(14.dp))

                        // Grid idêntico ao sistema PWA com exatamente as 3 informações
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            // 1. Quantidade de Endereços
                            Card(
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(12.dp),
                                colors = CardDefaults.cardColors(containerColor = Color(0xFFF1F5F9))
                            ) {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 8.dp, vertical = 10.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally
                                ) {
                                    Text(
                                        text = "$totalAddresses",
                                        fontSize = 20.sp,
                                        fontWeight = FontWeight.Black,
                                        color = TextPrimary
                                    )
                                    Spacer(modifier = Modifier.height(2.dp))
                                    Text(
                                        text = "Endereços",
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = TextSecondary
                                    )
                                }
                            }

                            // 2. Quantidade de Endereços já Realizados
                            Card(
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(12.dp),
                                colors = CardDefaults.cardColors(containerColor = Color(0xFFDCFCE7))
                            ) {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 8.dp, vertical = 10.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally
                                ) {
                                    Text(
                                        text = "$completedAddresses",
                                        fontSize = 20.sp,
                                        fontWeight = FontWeight.Black,
                                        color = Color(0xFF15803D)
                                    )
                                    Spacer(modifier = Modifier.height(2.dp))
                                    Text(
                                        text = "Realizados",
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Black,
                                        color = Color(0xFF166534)
                                    )
                                }
                            }

                            // 3. Porcentagem
                            Card(
                                modifier = Modifier.weight(1f),
                                shape = RoundedCornerShape(12.dp),
                                colors = CardDefaults.cardColors(containerColor = Color(0xFFEFF6FF))
                            ) {
                                Column(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(horizontal = 8.dp, vertical = 10.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally
                                ) {
                                    Text(
                                        text = "$progressPercentageInt%",
                                        fontSize = 20.sp,
                                        fontWeight = FontWeight.Black,
                                        color = BluePrimary
                                    )
                                    Spacer(modifier = Modifier.height(2.dp))
                                    Text(
                                        text = "Porcentagem",
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Black,
                                        color = Color(0xFF0369A1)
                                    )
                                }
                            }
                        }

                        Spacer(modifier = Modifier.height(10.dp))

                        // Barra de Progresso visual integrada
                        LinearProgressIndicator(
                            progress = { progressFraction },
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(5.dp)
                                .clip(RoundedCornerShape(3.dp)),
                            color = if (completedAddresses >= totalAddresses && totalAddresses > 0) Color(0xFF059669) else BluePrimary,
                            trackColor = Color(0xFFE2E8F0)
                        )
                    }
                }
            }

            // 3. Campo de Busca Rápida (Móvel no Scroll)
            item(key = "header_search_box") {
                Box(modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp)) {
                    OutlinedTextField(
                        value = uiState.searchQuery,
                        onValueChange = { viewModel.setSearchQuery(it.uppercase(Locale.getDefault())) },
                        placeholder = { Text("Buscar cliente, preventiva, O.S. ou rua...", fontSize = 12.sp) },
                        leadingIcon = {
                            Icon(
                                imageVector = Icons.Default.Search,
                                contentDescription = null,
                                tint = TextSecondary,
                                modifier = Modifier.size(18.dp)
                            )
                        },
                        modifier = Modifier.fillMaxWidth(),
                        shape = RoundedCornerShape(12.dp),
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = Color.White,
                            unfocusedContainerColor = Color.White
                        ),
                        singleLine = true
                    )
                }
            }

            // 4. Filtros Rápidos por Tipo e Status (Móvel no Scroll)
            item(key = "header_filters_row") {
                val filters = listOf(
                    "TODAS" to "Todas as Visitas (${uiState.totalVisitsCount})",
                    "PREVENTIVAS" to "🛡️ Preventivas (${uiState.preventiveCount})",
                    "ORDENS" to "🔧 Chamados O.S. (${uiState.correctiveCount})",
                    "aberta" to "Pendentes (${uiState.openCount})",
                    "finalizada" to "Concluídas (${uiState.completedCount})"
                )

                LazyRow(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                ) {
                    items(filters) { (key, label) ->
                        val isSelected = uiState.selectedFilter == key
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(20.dp))
                                .background(if (isSelected) BluePrimary else Color.White)
                                .border(1.dp, if (isSelected) BluePrimary else Color(0xFFE2E8F0), RoundedCornerShape(20.dp))
                                .clickable { viewModel.setFilter(key) }
                                .padding(horizontal = 12.dp, vertical = 6.dp)
                        ) {
                            Text(
                                text = label,
                                fontSize = 11.sp,
                                fontWeight = if (isSelected) FontWeight.Black else FontWeight.Bold,
                                color = if (isSelected) Color.White else TextSecondary
                            )
                        }
                    }
                }
            }

            // 5. Lista de Atendimentos do Roteiro (Cards de Endereços)
            if (uiState.filteredOrders.isEmpty()) {
                item(key = "empty_orders_state") {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 32.dp, vertical = 48.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                            Icon(
                                imageVector = when {
                                    uiState.isSelectedDateOutOfRetentionWindow -> Icons.Default.HistoryToggleOff
                                    uiState.isCustomDateSelected -> Icons.Default.EventBusy
                                    else -> Icons.Default.EventAvailable
                                },
                                contentDescription = null,
                                tint = if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFFDC2626) else Color(0xFF94A3B8),
                                modifier = Modifier.size(48.dp)
                            )
                            Spacer(modifier = Modifier.height(12.dp))
                            Text(
                                text = when {
                                    uiState.isSelectedDateOutOfRetentionWindow ->
                                        "Prazo de 5 dias excedido (${DateTimeUtils.formatDisplayDate(uiState.selectedDate)})"
                                    uiState.searchQuery.isNotBlank() ->
                                        "Nenhum atendimento encontrado para '${uiState.searchQuery}'"
                                    uiState.isCustomDateSelected ->
                                        "Nenhum atendimento salvo para ${DateTimeUtils.formatDisplayDate(uiState.selectedDate)}"
                                    else ->
                                        "Nenhum atendimento encontrado para esta categoria."
                                },
                                fontSize = 13.sp,
                                color = if (uiState.isSelectedDateOutOfRetentionWindow) Color(0xFF991B1B) else TextPrimary,
                                fontWeight = FontWeight.Bold,
                                textAlign = TextAlign.Center
                            )
                            if (uiState.isSelectedDateOutOfRetentionWindow) {
                                Spacer(modifier = Modifier.height(6.dp))
                                Text(
                                    text = "O aplicativo mantém na memória do aparelho somente endereços dos últimos 5 dias (${DateTimeUtils.formatDisplayDate(uiState.minRetentionDate)} até hoje). Dados mais antigos são removidos automaticamente.",
                                    fontSize = 12.sp,
                                    color = TextSecondary,
                                    textAlign = TextAlign.Center
                                )
                            } else if (uiState.isCustomDateSelected && uiState.searchQuery.isBlank()) {
                                Spacer(modifier = Modifier.height(6.dp))
                                Text(
                                    text = "Escolha outra data dentro dos últimos 5 dias no calendário ou volte para o roteiro de hoje.",
                                    fontSize = 12.sp,
                                    color = TextSecondary,
                                    textAlign = TextAlign.Center
                                )
                            }
                            Spacer(modifier = Modifier.height(14.dp))
                            if (uiState.isCustomDateSelected) {
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Button(
                                        onClick = { viewModel.resetToToday() },
                                        colors = ButtonDefaults.buttonColors(containerColor = BluePrimary)
                                    ) {
                                        Icon(imageVector = Icons.Default.Today, contentDescription = null, modifier = Modifier.size(16.dp))
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(text = "Voltar para Hoje", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                    if (!uiState.isSelectedDateOutOfRetentionWindow) {
                                        OutlinedButton(onClick = { showDatePickerDialog = true }) {
                                            Icon(imageVector = Icons.Default.CalendarMonth, contentDescription = null, modifier = Modifier.size(16.dp))
                                            Spacer(modifier = Modifier.width(6.dp))
                                            Text(text = "Outra Data", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                            } else {
                                Button(
                                    onClick = { viewModel.forceSync() },
                                    colors = ButtonDefaults.buttonColors(containerColor = BluePrimary)
                                ) {
                                    Icon(imageVector = Icons.Default.Refresh, contentDescription = null, modifier = Modifier.size(16.dp))
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(text = "Sincronizar Roteiro", fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                        }
                    }
                }
            } else {
                itemsIndexed(uiState.filteredOrders, key = { _, item -> item.id }) { index, order ->
                    val progress = uiState.progressMap[order.id]
                    ServiceOrderCard(
                        order = order,
                        stopIndex = index + 1,
                        completedMachines = progress?.first ?: 0,
                        totalMachines = progress?.second ?: 0,
                        onClick = { onOrderClick(order.id) }
                    )
                }
            }
        }
    }

    if (showDatePickerDialog) {
        OfflineRouteCalendarDialog(
            todayIso = uiState.todayDate,
            minRetentionIso = uiState.minRetentionDate,
            selectedIso = uiState.selectedDate,
            offlineCountsByDate = uiState.offlineDatesCountMap,
            offlinePendingByDate = uiState.offlinePendingCountByDate,
            onSelectDate = { chosenIso ->
                viewModel.selectDate(chosenIso)
                showDatePickerDialog = false
            },
            onResetToToday = {
                viewModel.resetToToday()
                showDatePickerDialog = false
            },
            onDismiss = { showDatePickerDialog = false }
        )
    }
}

/**
 * Calendário discreto e offline-first para consulta de endereços anteriores.
 * - Destaca claramente a janela segura de 5 dias mantida na memória do aparelho [hoje-5 .. hoje].
 * - Exibe quantidade de endereços salvos offline e pendentes por data.
 * - Caso o técnico escolha uma data anterior ao prazo de 5 dias, informa que o prazo expirou
 *   e não exibe endereços (conforme regra de retenção local de 5 dias).
 */
@Composable
private fun OfflineRouteCalendarDialog(
    todayIso: String,
    minRetentionIso: String,
    selectedIso: String,
    offlineCountsByDate: Map<String, Int>,
    offlinePendingByDate: Map<String, Int>,
    onSelectDate: (String) -> Unit,
    onResetToToday: () -> Unit,
    onDismiss: () -> Unit
) {
    val initialCal = remember(selectedIso, todayIso) {
        val base = if (DateTimeUtils.isIsoDate(selectedIso)) selectedIso else todayIso
        DateTimeUtils.isoDateToCalendar(base)
    }
    var displayedYear by remember { mutableStateOf(initialCal.get(Calendar.YEAR)) }
    var displayedMonth by remember { mutableStateOf(initialCal.get(Calendar.MONTH)) } // 0-based
    var expiredSelectionWarning by remember { mutableStateOf<String?>(null) }

    val todayCal = remember(todayIso) { DateTimeUtils.isoDateToCalendar(todayIso) }
    val todayYear = todayCal.get(Calendar.YEAR)
    val todayMonth = todayCal.get(Calendar.MONTH)
    val canGoNextMonth = (displayedYear < todayYear) || (displayedYear == todayYear && displayedMonth < todayMonth)

    val retentionDates = remember(todayIso) { DateTimeUtils.getOfflineRetentionDates(todayIso) }

    val monthNames = listOf(
        "Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho",
        "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"
    )
    val weekHeaders = listOf("D", "S", "T", "Q", "Q", "S", "S")

    // Calcula dias do mês exibido
    val calendarCells = remember(displayedYear, displayedMonth) {
        val cal = Calendar.getInstance().apply {
            set(Calendar.YEAR, displayedYear)
            set(Calendar.MONTH, displayedMonth)
            set(Calendar.DAY_OF_MONTH, 1)
        }
        val firstDayOfWeek = cal.get(Calendar.DAY_OF_WEEK) - Calendar.SUNDAY // 0..6
        val daysInMonth = cal.getActualMaximum(Calendar.DAY_OF_MONTH)
        val cells = mutableListOf<Int?>()
        repeat(firstDayOfWeek) { cells.add(null) }
        for (day in 1..daysInMonth) {
            cells.add(day)
        }
        while (cells.size % 7 != 0) {
            cells.add(null)
        }
        cells
    }

    Dialog(onDismissRequest = onDismiss) {
        Card(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(20.dp),
            colors = CardDefaults.cardColors(containerColor = Color.White),
            elevation = CardDefaults.cardElevation(defaultElevation = 8.dp)
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(16.dp)
            ) {
                // Cabeçalho do Calendário
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .size(30.dp)
                                .clip(RoundedCornerShape(8.dp))
                                .background(BluePrimary.copy(alpha = 0.12f)),
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.CalendarMonth,
                                contentDescription = null,
                                tint = BluePrimary,
                                modifier = Modifier.size(17.dp)
                            )
                        }
                        Spacer(modifier = Modifier.width(8.dp))
                        Column {
                            Text(
                                text = "Datas do Roteiro",
                                fontSize = 14.sp,
                                fontWeight = FontWeight.Black,
                                color = TextPrimary
                            )
                            Text(
                                text = "Salvo offline: últimos 5 dias",
                                fontSize = 10.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = TextSecondary
                            )
                        }
                    }

                    IconButton(
                        onClick = onDismiss,
                        modifier = Modifier.size(28.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Close,
                            contentDescription = "Fechar",
                            tint = TextSecondary,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }

                Spacer(modifier = Modifier.height(12.dp))

                // Atalho rápido das datas disponíveis na memória offline (Hoje até 5 dias atrás)
                Text(
                    text = "DISPONÍVEL OFFLINE NO APARELHO",
                    fontSize = 9.sp,
                    fontWeight = FontWeight.Black,
                    color = Color(0xFF64748B),
                    letterSpacing = 0.5.sp
                )
                Spacer(modifier = Modifier.height(6.dp))

                LazyRow(
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.fillMaxWidth()
                ) {
                    items(retentionDates) { isoDay ->
                        val isSelected = isoDay == selectedIso
                        val totalCount = offlineCountsByDate[isoDay] ?: 0
                        val pendingCount = offlinePendingByDate[isoDay] ?: 0
                        val label = DateTimeUtils.formatFriendlyDayLabel(isoDay, todayIso)

                        Column(
                            modifier = Modifier
                                .clip(RoundedCornerShape(10.dp))
                                .background(
                                    when {
                                        isSelected -> BluePrimary
                                        pendingCount > 0 && isoDay != todayIso -> Color(0xFFFEF3C7)
                                        totalCount > 0 -> Color(0xFFF1F5F9)
                                        else -> Color(0xFFF8FAFC)
                                    }
                                )
                                .border(
                                    width = 1.dp,
                                    color = when {
                                        isSelected -> BluePrimary
                                        pendingCount > 0 && isoDay != todayIso -> Color(0xFFF59E0B).copy(alpha = 0.45f)
                                        else -> Color(0xFFE2E8F0)
                                    },
                                    shape = RoundedCornerShape(10.dp)
                                )
                                .clickable { onSelectDate(isoDay) }
                                .padding(horizontal = 10.dp, vertical = 6.dp),
                            horizontalAlignment = Alignment.CenterHorizontally
                        ) {
                            Text(
                                text = label,
                                fontSize = 11.sp,
                                fontWeight = FontWeight.Bold,
                                color = if (isSelected) Color.White else TextPrimary
                            )
                            Text(
                                text = when {
                                    totalCount == 0 -> "Sem rota"
                                    pendingCount > 0 && isoDay != todayIso -> "$pendingCount pend."
                                    else -> "$totalCount end."
                                },
                                fontSize = 9.sp,
                                fontWeight = FontWeight.SemiBold,
                                color = when {
                                    isSelected -> Color.White.copy(alpha = 0.9f)
                                    pendingCount > 0 && isoDay != todayIso -> Color(0xFFB45309)
                                    totalCount > 0 -> Color(0xFF059669)
                                    else -> Color(0xFF94A3B8)
                                }
                            )
                        }
                    }
                }

                Spacer(modifier = Modifier.height(14.dp))

                // Navegação de Mês do Calendário Mensal
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(Color(0xFFF8FAFC))
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(
                        onClick = {
                            if (displayedMonth == 0) {
                                displayedMonth = 11
                                displayedYear -= 1
                            } else {
                                displayedMonth -= 1
                            }
                        },
                        modifier = Modifier.size(30.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.ChevronLeft,
                            contentDescription = "Mês anterior",
                            tint = TextPrimary,
                            modifier = Modifier.size(20.dp)
                        )
                    }

                    Text(
                        text = "${monthNames[displayedMonth]} $displayedYear",
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Black,
                        color = TextPrimary
                    )

                    IconButton(
                        onClick = {
                            if (canGoNextMonth) {
                                if (displayedMonth == 11) {
                                    displayedMonth = 0
                                    displayedYear += 1
                                } else {
                                    displayedMonth += 1
                                }
                            }
                        },
                        enabled = canGoNextMonth,
                        modifier = Modifier.size(30.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.ChevronRight,
                            contentDescription = "Próximo mês",
                            tint = if (canGoNextMonth) TextPrimary else Color(0xFFCBD5E1),
                            modifier = Modifier.size(20.dp)
                        )
                    }
                }

                Spacer(modifier = Modifier.height(8.dp))

                // Cabeçalho dos dias da semana
                Row(modifier = Modifier.fillMaxWidth()) {
                    weekHeaders.forEach { dayLetter ->
                        Text(
                            text = dayLetter,
                            modifier = Modifier.weight(1f),
                            textAlign = TextAlign.Center,
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Black,
                            color = Color(0xFF94A3B8)
                        )
                    }
                }

                Spacer(modifier = Modifier.height(6.dp))

                // Grade de dias do mês
                val rows = calendarCells.chunked(7)
                Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    rows.forEach { week ->
                        Row(modifier = Modifier.fillMaxWidth()) {
                            week.forEach { dayNum ->
                                if (dayNum == null) {
                                    Spacer(modifier = Modifier.weight(1f).height(38.dp))
                                } else {
                                    val cellIso = String.format(
                                        Locale.US,
                                        "%04d-%02d-%02d",
                                        displayedYear,
                                        displayedMonth + 1,
                                        dayNum
                                    )
                                    val isToday = cellIso == todayIso
                                    val isSelected = cellIso == selectedIso
                                    val isInWindow = cellIso >= minRetentionIso && cellIso <= todayIso
                                    val isFuture = cellIso > todayIso
                                    val isExpiredPast = cellIso < minRetentionIso
                                    val savedCount = offlineCountsByDate[cellIso] ?: 0
                                    val pendingCount = offlinePendingByDate[cellIso] ?: 0

                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(38.dp)
                                            .padding(horizontal = 2.dp)
                                            .clip(RoundedCornerShape(10.dp))
                                            .background(
                                                when {
                                                    isSelected -> BluePrimary
                                                    isInWindow && isToday -> BluePrimary.copy(alpha = 0.12f)
                                                    isInWindow -> Color(0xFFF8FAFC)
                                                    else -> Color.Transparent
                                                }
                                            )
                                            .border(
                                                width = if (isToday && !isSelected) 1.dp else 0.dp,
                                                color = if (isToday && !isSelected) BluePrimary.copy(alpha = 0.5f) else Color.Transparent,
                                                shape = RoundedCornerShape(10.dp)
                                            )
                                            .clickable(enabled = !isFuture) {
                                                if (isExpiredPast) {
                                                    expiredSelectionWarning = "A data ${DateTimeUtils.formatDisplayDate(cellIso)} ultrapassou o limite de 5 dias na memória do aparelho. Nenhum endereço será exibido."
                                                    onSelectDate(cellIso)
                                                } else {
                                                    expiredSelectionWarning = null
                                                    onSelectDate(cellIso)
                                                }
                                            },
                                        contentAlignment = Alignment.Center
                                    ) {
                                        Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                            Text(
                                                text = "$dayNum",
                                                fontSize = 12.sp,
                                                fontWeight = if (isSelected || isToday || isInWindow) FontWeight.Bold else FontWeight.Normal,
                                                color = when {
                                                    isSelected -> Color.White
                                                    isFuture -> Color(0xFFE2E8F0)
                                                    isExpiredPast -> Color(0xFFCBD5E1)
                                                    isToday -> BluePrimary
                                                    else -> TextPrimary
                                                }
                                            )
                                            if (isInWindow && savedCount > 0) {
                                                Spacer(modifier = Modifier.height(2.dp))
                                                Box(
                                                    modifier = Modifier
                                                        .size(4.dp)
                                                        .clip(CircleShape)
                                                        .background(
                                                            when {
                                                                isSelected -> Color.White
                                                                pendingCount > 0 -> Color(0xFFF59E0B)
                                                                else -> Color(0xFF10B981)
                                                            }
                                                        )
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                if (!expiredSelectionWarning.isNullOrBlank()) {
                    Spacer(modifier = Modifier.height(10.dp))
                    Text(
                        text = expiredSelectionWarning.orEmpty(),
                        fontSize = 10.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = Color(0xFFDC2626)
                    )
                }

                Spacer(modifier = Modifier.height(12.dp))

                // Rodapé discreto explicando a proteção offline de 5 dias
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(10.dp))
                        .background(Color(0xFFF1F5F9))
                        .padding(horizontal = 10.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Default.OfflinePin,
                        contentDescription = null,
                        tint = Color(0xFF059669),
                        modifier = Modifier.size(16.dp)
                    )
                    Spacer(modifier = Modifier.width(8.dp))
                    Text(
                        text = "Memória offline segura de ${DateTimeUtils.formatShortDate(minRetentionIso)} até hoje. Datas mais antigas não são exibidas.",
                        fontSize = 10.sp,
                        color = TextSecondary,
                        lineHeight = 13.sp
                    )
                }

                Spacer(modifier = Modifier.height(10.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.End
                ) {
                    if (selectedIso != todayIso) {
                        TextButton(onClick = onResetToToday) {
                            Text(
                                text = "Voltar para Hoje",
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Bold,
                                color = BluePrimary
                            )
                        }
                    }
                    TextButton(onClick = onDismiss) {
                        Text(
                            text = "Fechar",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold,
                            color = TextSecondary
                        )
                    }
                }
            }
        }
    }
}
