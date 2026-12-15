package com.lefrio.atendimento

import android.app.Application
import com.google.firebase.FirebaseApp
import com.lefrio.atendimento.data.local.AppDatabase
import com.lefrio.atendimento.data.sync.ConnectionTelemetryManager
import com.lefrio.atendimento.data.sync.NetworkConnectivityMonitor
import com.lefrio.atendimento.data.sync.SyncWorker
import com.lefrio.atendimento.util.NetworkMonitor
import com.lefrio.atendimento.util.PhotoCaptureManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class LeFrioApplication : Application() {

    lateinit var database: AppDatabase
        private set

    private lateinit var connectivityMonitor: NetworkConnectivityMonitor
    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onCreate() {
        super.onCreate()

        // 1. Inicializa o Firebase
        FirebaseApp.initializeApp(this)

        // 2. Inicializa o banco de dados local Room (Offline-First)
        database = AppDatabase.getInstance(this)

        // 3. Agenda a rotina de sincronização periódica em segundo plano via WorkManager
        SyncWorker.schedulePeriodicSync(this)

        // 4. Se já houver internet validada na abertura do app, garante o envio de pendências offline via política KEEP
        if (NetworkMonitor.hasValidatedInternet(this)) {
            SyncWorker.triggerImmediateSync(this)
        }

        // 5. Inicia coordenador único de rede (com debounce de 5s de estabilidade 4G)
        connectivityMonitor = NetworkConnectivityMonitor(this)
        connectivityMonitor.startMonitoring()

        // 6. Inicia escuta silenciosa de teste de conexão (ping/pong em tempo real) para o técnico logado
        ConnectionTelemetryManager.startForCurrentTechnician(this)

        // 7. Rotina leve de higiene de memória local em background (remove registros e mídias sincronizadas com mais de 5 dias)
        appScope.launch {
            try {
                com.lefrio.atendimento.data.repository.ServiceOrderRepository(this@LeFrioApplication)
                    .pruneExpiredOfflineCache()
            } catch (_: Exception) {}
            PhotoCaptureManager.cleanupOldSyncedMediaIfDue(this@LeFrioApplication)
        }
    }
}
