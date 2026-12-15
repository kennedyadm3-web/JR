package com.lefrio.atendimento.ui.order

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.speech.RecognizerIntent
import android.view.WindowManager
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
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
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import coil.compose.AsyncImage
import com.lefrio.atendimento.data.local.entity.EquipmentChecklistEntity
import com.lefrio.atendimento.ui.order.components.EquipmentCard
import com.lefrio.atendimento.ui.signature.components.SignaturePad
import com.lefrio.atendimento.ui.signature.components.SignaturePath
import com.lefrio.atendimento.ui.theme.BluePrimary
import com.lefrio.atendimento.ui.theme.TextPrimary
import com.lefrio.atendimento.ui.theme.TextSecondary
import com.lefrio.atendimento.util.PhotoCaptureManager
import com.lefrio.atendimento.util.VoiceReportTranscriber
import kotlinx.coroutines.delay
import java.io.File
import java.util.Locale

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrderDetailScreen(
    viewModel: OrderDetailViewModel,
    onBackClick: () -> Unit,
    onProceedToSignatureClick: (orderId: String) -> Unit
) {
    val uiState by viewModel.uiState.collectAsState()
    val context = LocalContext.current
    val photoCaptureManager = remember { PhotoCaptureManager(context) }

    val signaturePaths = remember { mutableStateListOf<SignaturePath>() }

    var currentPhotoFile by remember { mutableStateOf<File?>(null) }
    var currentTargetItem by remember { mutableStateOf<EquipmentChecklistEntity?>(null) }
    var photoTargetIsOther by remember { mutableStateOf(false) }
    var showPhotoSourceDialog by remember { mutableStateOf(false) }

    // Estado do formulário inline "+ Máquina" (igual ao sistema PWA)
    var showAddEquipmentForm by remember { mutableStateOf(false) }
    var newEqPatrimony by remember { mutableStateOf("") }
    var newEqSector by remember { mutableStateOf("") }
    var newEqType by remember { mutableStateOf("SPLIT HI-WALL") }
    var newEqBrand by remember { mutableStateOf("") }
    var newEqBtus by remember { mutableStateOf("12000") }
    var typeMenuExpanded by remember { mutableStateOf(false) }
    val machineTypeOptions = listOf(
        "SPLIT HI-WALL",
        "SPLIT",
        "ACJ",
        "PISO TETO",
        "CASSETE",
        "MULTI SPLIT",
        "FANCOIL"
    )

    LaunchedEffect(uiState.finalizeSuccess) {
        if (uiState.finalizeSuccess) {
            val toastMsg = if (uiState.finalizeSyncedImmediately) {
                "Atendimento finalizado e salvo! Enviando ao servidor em segundo plano."
            } else {
                "Atendimento salvo com segurança no aparelho! Será enviado automaticamente assim que houver internet estável."
            }
            Toast.makeText(context, toastMsg, Toast.LENGTH_LONG).show()
        }
    }

    LaunchedEffect(uiState.infoMessage) {
        uiState.infoMessage?.let { msg ->
            Toast.makeText(context, msg, Toast.LENGTH_SHORT).show()
            viewModel.clearInfoMessage()
        }
    }

    LaunchedEffect(uiState.errorMessage) {
        uiState.errorMessage?.let { err ->
            Toast.makeText(context, err, Toast.LENGTH_LONG).show()
            viewModel.clearErrorMessage()
        }
    }

    // Launcher da Câmera nativa protegido contra exceções e falhas de memória
    val cameraLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.TakePicture()
    ) { success ->
        try {
            if (success && currentPhotoFile != null) {
                val compressed = photoCaptureManager.compressPhoto(currentPhotoFile!!)
                if (photoTargetIsOther) {
                    viewModel.attachOtherPhoto(compressed.absolutePath)
                } else if (currentTargetItem != null) {
                    viewModel.attachPhotoToEquipment(currentTargetItem!!, compressed.absolutePath)
                    Toast.makeText(context, "Foto salva com sucesso!", Toast.LENGTH_SHORT).show()
                }
            }
        } catch (t: Throwable) {
            Toast.makeText(context, "Erro ao processar foto: ${t.message ?: "Falha na imagem"}", Toast.LENGTH_SHORT).show()
        }
    }

    // Launcher de Seleção de Foto da Galeria
    val galleryLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.GetContent()
    ) { uri: Uri? ->
        try {
            if (uri != null && uiState.order != null) {
                val targetKey = if (photoTargetIsOther) "OTHER_${System.currentTimeMillis()}" else (currentTargetItem?.equipmentId ?: "EQ")
                val savedFile = photoCaptureManager.saveGalleryImageUri(
                    sourceUri = uri,
                    orderId = uiState.order!!.id,
                    equipmentId = targetKey
                )
                if (savedFile != null) {
                    if (photoTargetIsOther) {
                        viewModel.attachOtherPhoto(savedFile.absolutePath)
                    } else if (currentTargetItem != null) {
                        viewModel.attachPhotoToEquipment(currentTargetItem!!, savedFile.absolutePath)
                        Toast.makeText(context, "Imagem anexada com sucesso!", Toast.LENGTH_SHORT).show()
                    }
                } else {
                    Toast.makeText(context, "Não foi possível carregar o arquivo da imagem", Toast.LENGTH_SHORT).show()
                }
            }
        } catch (t: Throwable) {
            Toast.makeText(context, "Erro ao anexar imagem: ${t.message ?: "Falha na galeria"}", Toast.LENGTH_SHORT).show()
        }
    }

    // Launcher para solicitar permissão de câmera antes de disparar
    val cameraPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { isGranted ->
        if (isGranted) {
            try {
                if (uiState.order != null && (photoTargetIsOther || currentTargetItem != null)) {
                    val targetKey = if (photoTargetIsOther) "OTHER_${System.currentTimeMillis()}" else currentTargetItem!!.equipmentId
                    val (uri, file) = photoCaptureManager.createPhotoUri(uiState.order!!.id, targetKey)
                    currentPhotoFile = file
                    cameraLauncher.launch(uri)
                }
            } catch (t: Throwable) {
                Toast.makeText(context, "Não foi possível iniciar a câmera: ${t.message ?: "Erro no app"}", Toast.LENGTH_LONG).show()
            }
        } else {
            Toast.makeText(context, "Permissão de câmera não concedida. Você pode escolher uma foto da galeria.", Toast.LENGTH_LONG).show()
        }
    }

    fun launchCameraSafely() {
        try {
            val permissionCheck = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA)
            if (permissionCheck == PackageManager.PERMISSION_GRANTED) {
                if (uiState.order != null && (photoTargetIsOther || currentTargetItem != null)) {
                    val targetKey = if (photoTargetIsOther) "OTHER_${System.currentTimeMillis()}" else currentTargetItem!!.equipmentId
                    val (uri, file) = photoCaptureManager.createPhotoUri(uiState.order!!.id, targetKey)
                    currentPhotoFile = file
                    cameraLauncher.launch(uri)
                }
            } else {
                cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
            }
        } catch (t: Throwable) {
            Toast.makeText(context, "Erro ao abrir câmera: ${t.message ?: "Câmera indisponível"}", Toast.LENGTH_SHORT).show()
        }
    }

    // --- GRAVAÇÃO E TRANSCRIÇÃO DE ÁUDIO EXCLUSIVA PARA O CAMPO RELATÓRIO TÉCNICO (PREVENTIVA) ---
    var isRecordingReportAudio by remember { mutableStateOf(false) }
    var partialVoiceTranscript by remember { mutableStateOf("") }
    var voiceAudioLevel by remember { mutableFloatStateOf(0f) }
    var recordingElapsedSeconds by remember { mutableIntStateOf(0) }

    val fallbackSpeechLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.StartActivityForResult()
    ) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            val matches = result.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
            val spoken = matches?.firstOrNull()?.trim().orEmpty()
            if (spoken.isNotBlank()) {
                viewModel.appendRouteNotesFromVoice(spoken)
                Toast.makeText(context, "Áudio transcrito no Relatório Técnico!", Toast.LENGTH_SHORT).show()
            }
        }
    }

    val voiceTranscriber = remember(context) {
        VoiceReportTranscriber(
            context = context,
            onListeningStateChanged = { listening ->
                isRecordingReportAudio = listening
            },
            onPartialTranscript = { partial ->
                partialVoiceTranscript = partial
            },
            onFinalSegment = { segment ->
                viewModel.appendRouteNotesFromVoice(segment)
            },
            onAudioLevelChanged = { level ->
                voiceAudioLevel = level
            },
            onError = { errMsg ->
                Toast.makeText(context, errMsg, Toast.LENGTH_LONG).show()
            },
            onFallbackToSystemIntent = {
                try {
                    val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE, "pt-BR")
                        putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "pt-BR")
                        putExtra(RecognizerIntent.EXTRA_PROMPT, "Fale o relatório técnico do atendimento...")
                    }
                    fallbackSpeechLauncher.launch(intent)
                } catch (_: Throwable) {
                    Toast.makeText(
                        context,
                        "Serviço de reconhecimento de voz indisponível neste aparelho.",
                        Toast.LENGTH_LONG
                    ).show()
                }
            }
        )
    }

    val audioPermissionLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission()
    ) { isGranted ->
        if (isGranted) {
            voiceTranscriber.start()
        } else {
            Toast.makeText(
                context,
                "Permissão de microfone necessária para gravar e transcrever o Relatório Técnico.",
                Toast.LENGTH_LONG
            ).show()
        }
    }

    fun toggleVoiceReportRecording() {
        if (isRecordingReportAudio) {
            voiceTranscriber.stop()
            Toast.makeText(context, "Gravação finalizada e transcrita no Relatório Técnico.", Toast.LENGTH_SHORT).show()
        } else {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            if (granted) {
                voiceTranscriber.start()
            } else {
                audioPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO)
            }
        }
    }

    LaunchedEffect(isRecordingReportAudio) {
        if (isRecordingReportAudio) {
            recordingElapsedSeconds = 0
            while (isRecordingReportAudio) {
                delay(1000L)
                recordingElapsedSeconds += 1
            }
        } else {
            recordingElapsedSeconds = 0
        }
    }

    LaunchedEffect(uiState.order?.status) {
        if (uiState.order?.status == "finalizada" && isRecordingReportAudio) {
            voiceTranscriber.stop()
        }
    }

    DisposableEffect(isRecordingReportAudio) {
        val window = (context as? Activity)?.window
        if (isRecordingReportAudio) {
            window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
        onDispose {
            window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    DisposableEffect(voiceTranscriber) {
        onDispose {
            voiceTranscriber.release()
        }
    }

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    val isPrev = uiState.order?.type?.contains("PREVENTIVA", ignoreCase = true) == true
                    Text(
                        text = if (isPrev) "Preventiva • ${uiState.order?.osNumber ?: "..."}" else "O.S. #${uiState.order?.osNumber ?: "..."}",
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Black,
                        color = BluePrimary
                    )
                },
                navigationIcon = {
                    IconButton(onClick = onBackClick) {
                        Icon(imageVector = Icons.Default.ArrowBack, contentDescription = "Voltar", tint = TextPrimary)
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = Color.White)
            )
        },
        containerColor = Color(0xFFF8FAFC)
    ) { paddingValues ->
        val order = uiState.order

        if (order == null) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues),
                contentAlignment = Alignment.Center
            ) {
                CircularProgressIndicator(color = BluePrimary)
            }
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxSize()
                    .padding(paddingValues),
                contentPadding = PaddingValues(bottom = 24.dp)
            ) {
                // Card de Cabeçalho com Informações da O.S. e GPS
                item {
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(14.dp),
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = Color.White),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                    ) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            val isPrev = order.type.contains("PREVENTIVA", ignoreCase = true)
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(if (isPrev) Color(0xFFE0F2FE) else Color(0xFFF3E8FF))
                                    .padding(horizontal = 8.dp, vertical = 3.dp)
                            ) {
                                Text(
                                    text = if (isPrev) "MANUTENÇÃO PREVENTIVA (PMOC)" else "ORDEM DE SERVIÇO",
                                    fontSize = 10.sp,
                                    fontWeight = FontWeight.Black,
                                    color = if (isPrev) Color(0xFF0369A1) else Color(0xFF6B21A8)
                                )
                            }

                            Spacer(modifier = Modifier.height(8.dp))

                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = order.clientName,
                                    fontWeight = FontWeight.Black,
                                    fontSize = 15.sp,
                                    color = TextPrimary
                                )

                                if (order.status == "aberta") {
                                    Button(
                                        onClick = { viewModel.startService() },
                                        shape = RoundedCornerShape(8.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = BluePrimary),
                                        contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                        modifier = Modifier.height(32.dp)
                                    ) {
                                        Text(text = "INICIAR ATENDIMENTO", fontSize = 10.sp, fontWeight = FontWeight.Black)
                                    }
                                }
                            }

                            Spacer(modifier = Modifier.height(6.dp))

                            // Endereço completo
                            val fullAddress = "${order.addressStreet}${order.addressNumber?.let { ", $it" } ?: ""}${order.addressCity?.let { " - $it" } ?: ""}"
                            Text(
                                text = fullAddress,
                                fontSize = 12.sp,
                                color = TextSecondary,
                                fontWeight = FontWeight.Medium
                            )

                            Spacer(modifier = Modifier.height(10.dp))

                            // Botão de Navegação GPS
                            OutlinedButton(
                                onClick = {
                                    val gmmIntentUri = Uri.parse("geo:0,0?q=" + Uri.encode(fullAddress))
                                    val mapIntent = Intent(Intent.ACTION_VIEW, gmmIntentUri)
                                    try {
                                        context.startActivity(mapIntent)
                                    } catch (e: Exception) {
                                        Toast.makeText(context, "Nenhum aplicativo de GPS encontrado", Toast.LENGTH_SHORT).show()
                                    }
                                },
                                shape = RoundedCornerShape(10.dp),
                                modifier = Modifier.fillMaxWidth().height(38.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.Navigation,
                                    contentDescription = null,
                                    tint = BluePrimary,
                                    modifier = Modifier.size(16.dp)
                                )
                                Spacer(modifier = Modifier.width(6.dp))
                                Text(
                                    text = "NAVEGAR VIA GPS (MAPS / WAZE)",
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.Bold,
                                    color = BluePrimary
                                )
                            }
                        }
                    }
                }

                // Barra de Progresso dos Equipamentos + Botão "+ Máquina" (igual ao PWA)
                item {
                    Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp)) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = "Máquinas da Planilha (${uiState.completedCount}/${uiState.totalCount})",
                                    fontWeight = FontWeight.Black,
                                    fontSize = 13.sp,
                                    color = TextPrimary
                                )
                                Text(
                                    text = "${(uiState.progressPercentage * 100).toInt()}% atendido",
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 11.sp,
                                    color = BluePrimary
                                )
                            }

                            if (order.status != "finalizada") {
                                Button(
                                    onClick = { showAddEquipmentForm = !showAddEquipmentForm },
                                    shape = RoundedCornerShape(9.dp),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = Color(0xFFF59E0B),
                                        contentColor = Color(0xFF0F172A)
                                    ),
                                    contentPadding = PaddingValues(horizontal = 10.dp, vertical = 4.dp),
                                    modifier = Modifier.height(32.dp)
                                ) {
                                    Icon(
                                        imageVector = if (showAddEquipmentForm) Icons.Default.Close else Icons.Default.Add,
                                        contentDescription = null,
                                        modifier = Modifier.size(15.dp)
                                    )
                                    Spacer(modifier = Modifier.width(4.dp))
                                    Text(
                                        text = if (showAddEquipmentForm) "FECHAR" else "+ MÁQUINA",
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Black
                                    )
                                }
                            }
                        }

                        Spacer(modifier = Modifier.height(6.dp))

                        LinearProgressIndicator(
                            progress = uiState.progressPercentage,
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(6.dp)
                                .clip(RoundedCornerShape(3.dp)),
                            color = if (uiState.progressPercentage == 1f) Color(0xFF059669) else BluePrimary,
                            trackColor = Color(0xFFE2E8F0)
                        )
                    }
                    Spacer(modifier = Modifier.height(6.dp))
                }

                // Formulário Inline para Adicionar Nova Máquina em Campo (igual ao PWA)
                if (showAddEquipmentForm && order.status != "finalizada") {
                    item {
                        Card(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 6.dp)
                                .border(1.5.dp, Color(0xFFFCD34D), RoundedCornerShape(16.dp)),
                            shape = RoundedCornerShape(16.dp),
                            colors = CardDefaults.cardColors(containerColor = Color(0xFFFFFBEB)),
                            elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                        ) {
                            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            imageVector = Icons.Default.AddCircle,
                                            contentDescription = null,
                                            tint = Color(0xFFD97706),
                                            modifier = Modifier.size(18.dp)
                                        )
                                        Spacer(modifier = Modifier.width(6.dp))
                                        Text(
                                            text = "NOVA MÁQUINA ENCONTRADA NO LOCAL",
                                            fontSize = 11.sp,
                                            fontWeight = FontWeight.Black,
                                            color = Color(0xFF78350F)
                                        )
                                    }
                                    IconButton(
                                        onClick = { showAddEquipmentForm = false },
                                        modifier = Modifier.size(24.dp)
                                    ) {
                                        Icon(
                                            imageVector = Icons.Default.Close,
                                            contentDescription = "Fechar",
                                            tint = Color(0xFFB45309),
                                            modifier = Modifier.size(16.dp)
                                        )
                                    }
                                }

                                OutlinedTextField(
                                    value = newEqSector,
                                    onValueChange = { newEqSector = it.uppercase(Locale.getDefault()) },
                                    label = { Text("Nome Completo do Setor *", fontSize = 11.sp) },
                                    placeholder = { Text("Ex: Sala de Reunião 2º Andar", fontSize = 11.sp) },
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(10.dp),
                                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                    singleLine = true,
                                    colors = OutlinedTextFieldDefaults.colors(
                                        focusedContainerColor = Color.White,
                                        unfocusedContainerColor = Color.White
                                    )
                                )

                                // Seletor de Tipo de Máquina
                                Box(modifier = Modifier.fillMaxWidth()) {
                                    OutlinedTextField(
                                        value = newEqType,
                                        onValueChange = {},
                                        readOnly = true,
                                        label = { Text("Tipo de Máquina", fontSize = 11.sp) },
                                        trailingIcon = {
                                            Icon(
                                                imageVector = Icons.Default.ArrowDropDown,
                                                contentDescription = null,
                                                tint = Color(0xFFB45309)
                                            )
                                        },
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .clickable { typeMenuExpanded = true },
                                        enabled = false,
                                        shape = RoundedCornerShape(10.dp),
                                        colors = OutlinedTextFieldDefaults.colors(
                                            disabledContainerColor = Color.White,
                                            disabledTextColor = TextPrimary,
                                            disabledBorderColor = Color(0xFF94A3B8),
                                            disabledLabelColor = TextSecondary
                                        )
                                    )
                                    DropdownMenu(
                                        expanded = typeMenuExpanded,
                                        onDismissRequest = { typeMenuExpanded = false }
                                    ) {
                                        machineTypeOptions.forEach { option ->
                                            DropdownMenuItem(
                                                text = { Text(option, fontSize = 12.sp, fontWeight = FontWeight.Bold) },
                                                onClick = {
                                                    newEqType = option
                                                    typeMenuExpanded = false
                                                }
                                            )
                                        }
                                    }
                                }

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp)
                                ) {
                                    OutlinedTextField(
                                        value = newEqBrand,
                                        onValueChange = { newEqBrand = it.uppercase(Locale.getDefault()) },
                                        label = { Text("Marca", fontSize = 11.sp) },
                                        placeholder = { Text("Ex: Carrier", fontSize = 11.sp) },
                                        modifier = Modifier.weight(1f),
                                        shape = RoundedCornerShape(10.dp),
                                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                        singleLine = true,
                                        colors = OutlinedTextFieldDefaults.colors(
                                            focusedContainerColor = Color.White,
                                            unfocusedContainerColor = Color.White
                                        )
                                    )

                                    OutlinedTextField(
                                        value = newEqBtus,
                                        onValueChange = { newEqBtus = it.uppercase(Locale.getDefault()) },
                                        label = { Text("Capacidade (BTUs)", fontSize = 11.sp) },
                                        placeholder = { Text("12000", fontSize = 11.sp) },
                                        modifier = Modifier.weight(1f),
                                        shape = RoundedCornerShape(10.dp),
                                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                        singleLine = true,
                                        colors = OutlinedTextFieldDefaults.colors(
                                            focusedContainerColor = Color.White,
                                            unfocusedContainerColor = Color.White
                                        )
                                    )
                                }

                                OutlinedTextField(
                                    value = newEqPatrimony,
                                    onValueChange = { newEqPatrimony = it.uppercase(Locale.getDefault()) },
                                    label = { Text("Patrimônio (Opcional)", fontSize = 11.sp) },
                                    placeholder = { Text("Em branco se não possuir", fontSize = 11.sp) },
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(10.dp),
                                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                    singleLine = true,
                                    colors = OutlinedTextFieldDefaults.colors(
                                        focusedContainerColor = Color.White,
                                        unfocusedContainerColor = Color.White
                                    )
                                )

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.End,
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    OutlinedButton(
                                        onClick = { showAddEquipmentForm = false },
                                        shape = RoundedCornerShape(10.dp)
                                    ) {
                                        Text("Cancelar", fontSize = 11.sp, fontWeight = FontWeight.Bold, color = Color(0xFF78350F))
                                    }
                                    Spacer(modifier = Modifier.width(8.dp))
                                    Button(
                                        onClick = {
                                            viewModel.addNewEquipment(
                                                sector = newEqSector,
                                                typeName = newEqType,
                                                brand = newEqBrand,
                                                btus = newEqBtus,
                                                patrimony = newEqPatrimony,
                                                onAdded = {
                                                    newEqSector = ""
                                                    newEqBrand = ""
                                                    newEqPatrimony = ""
                                                    newEqBtus = "12000"
                                                    showAddEquipmentForm = false
                                                }
                                            )
                                        },
                                        enabled = !uiState.isSavingEquipment,
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(containerColor = Color(0xFFD97706))
                                    ) {
                                        if (uiState.isSavingEquipment) {
                                            CircularProgressIndicator(
                                                modifier = Modifier.size(16.dp),
                                                color = Color.White,
                                                strokeWidth = 2.dp
                                            )
                                        } else {
                                            Icon(Icons.Default.Check, contentDescription = null, modifier = Modifier.size(15.dp))
                                            Spacer(modifier = Modifier.width(4.dp))
                                            Text("Salvar Nova Máquina", fontSize = 11.sp, fontWeight = FontWeight.Black)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // Lista de Equipamentos (Cards expansíveis inline como no PWA)
                itemsIndexed(uiState.checklistItems, key = { _, item -> item.id }) { index, item ->
                    val photos = viewModel.parsePhotoPaths(item.localPhotoPathsJson)
                    EquipmentCard(
                        orderIndex = index + 1,
                        item = item,
                        photos = photos,
                        onToggleAttend = {
                            viewModel.toggleAttendEquipment(item)
                        },
                        onToggleSkip = {
                            viewModel.toggleSkipEquipment(item)
                        },
                        onToggleRemoval = {
                            viewModel.toggleRemoveEquipment(item)
                        },
                        onTakePhotoClick = {
                            photoTargetIsOther = false
                            currentTargetItem = item
                            showPhotoSourceDialog = true
                        },
                        onDeletePhotoClick = { photoPath ->
                            viewModel.removePhotoFromEquipment(item, photoPath)
                        },
                        onSaveNotes = { notes ->
                            viewModel.updateEquipmentNotes(item, notes)
                        },
                        isOrderCompleted = order.status == "finalizada"
                    )
                }

                // SEÇÃO 1 APÓS LISTA DE MÁQUINAS: FOTOS DE OBSERVAÇÕES / OUTROS (até 4 fotos - igual ao PWA)
                item {
                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 6.dp),
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = Color.White),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                    ) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier
                                        .size(30.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(Color(0xFFFEF3C7)),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.PhotoCamera,
                                        contentDescription = null,
                                        tint = Color(0xFFD97706),
                                        modifier = Modifier.size(17.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(10.dp))
                                Column {
                                    Text(
                                        text = "FOTOS DE OBSERVAÇÕES / OUTROS (${uiState.otherPhotos.size}/4)",
                                        fontWeight = FontWeight.Black,
                                        fontSize = 12.sp,
                                        color = TextPrimary
                                    )
                                    Text(
                                        text = "Adicione até 4 fotos de aspectos gerais do local (parede, fiação, telhado, etc.).",
                                        fontSize = 10.sp,
                                        color = TextSecondary
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(12.dp))

                            LazyRow(
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                items(uiState.otherPhotos) { photoEntry ->
                                    val imageModel: Any = remember(photoEntry) {
                                        if (photoEntry.startsWith("data:image/")) {
                                            try {
                                                val base64Part = photoEntry.substringAfter("base64,")
                                                android.util.Base64.decode(base64Part, android.util.Base64.DEFAULT)
                                            } catch (_: Exception) {
                                                photoEntry
                                            }
                                        } else if (photoEntry.startsWith("http://") || photoEntry.startsWith("https://")) {
                                            photoEntry
                                        } else {
                                            File(photoEntry)
                                        }
                                    }

                                    Box(
                                        modifier = Modifier
                                            .size(86.dp)
                                            .clip(RoundedCornerShape(12.dp))
                                            .background(Color(0xFFE2E8F0))
                                            .border(1.dp, Color(0xFFCBD5E1), RoundedCornerShape(12.dp))
                                    ) {
                                        AsyncImage(
                                            model = imageModel,
                                            contentDescription = "Foto de observação",
                                            modifier = Modifier.fillMaxSize(),
                                            contentScale = ContentScale.Crop
                                        )
                                        if (order.status != "finalizada") {
                                            Box(
                                                modifier = Modifier
                                                    .align(Alignment.TopEnd)
                                                    .padding(4.dp)
                                                    .size(22.dp)
                                                    .clip(CircleShape)
                                                    .background(Color(0xFFE11D48))
                                                    .clickable { viewModel.removeOtherPhoto(photoEntry) },
                                                contentAlignment = Alignment.Center
                                            ) {
                                                Icon(
                                                    imageVector = Icons.Default.Close,
                                                    contentDescription = "Remover foto",
                                                    tint = Color.White,
                                                    modifier = Modifier.size(13.dp)
                                                )
                                            }
                                        }
                                    }
                                }

                                if (order.status != "finalizada" && uiState.otherPhotos.size < 4) {
                                    item {
                                        Box(
                                            modifier = Modifier
                                                .size(86.dp)
                                                .clip(RoundedCornerShape(12.dp))
                                                .background(Color(0xFFF8FAFC))
                                                .border(1.5.dp, Color(0xFFCBD5E1), RoundedCornerShape(12.dp))
                                                .clickable {
                                                    photoTargetIsOther = true
                                                    currentTargetItem = null
                                                    showPhotoSourceDialog = true
                                                },
                                            contentAlignment = Alignment.Center
                                        ) {
                                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                                Icon(
                                                    imageVector = Icons.Default.AddAPhoto,
                                                    contentDescription = "Adicionar foto de observação",
                                                    tint = BluePrimary,
                                                    modifier = Modifier.size(22.dp)
                                                )
                                                Spacer(modifier = Modifier.height(4.dp))
                                                Text(
                                                    text = "+ FOTO",
                                                    fontSize = 10.sp,
                                                    fontWeight = FontWeight.Black,
                                                    color = BluePrimary
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // SEÇÃO 2 LOGO ACIMA DA ÁREA DO FISCAL: RELATÓRIO TÉCNICO (Observações Gerais do Atendimento)
                item {
                    val isPreventiveOrder = order.type.contains("PREVENTIVA", ignoreCase = true) ||
                        order.id.startsWith("PREV_")
                    val minutesStr = (recordingElapsedSeconds / 60).toString().padStart(2, '0')
                    val secondsStr = (recordingElapsedSeconds % 60).toString().padStart(2, '0')

                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 6.dp),
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = Color.White),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                    ) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier
                                        .size(30.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(
                                            if (isPreventiveOrder) BluePrimary.copy(alpha = 0.12f)
                                            else Color(0xFFF59E0B).copy(alpha = 0.14f)
                                        ),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.Description,
                                        contentDescription = null,
                                        tint = if (isPreventiveOrder) BluePrimary else Color(0xFFB45309),
                                        modifier = Modifier.size(17.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(10.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = if (isPreventiveOrder) "RELATÓRIO TÉCNICO" else "OBSERVAÇÃO INTERNA",
                                        fontWeight = FontWeight.Black,
                                        fontSize = 13.sp,
                                        color = TextPrimary
                                    )
                                    Text(
                                        text = if (isPreventiveOrder) {
                                            "Observação geral exibida na folha de impressão e na tela de aprovação"
                                        } else {
                                            "Comunicação interna entre setores (não exibida na folha de impressão da O.S.)"
                                        },
                                        fontSize = 10.sp,
                                        color = TextSecondary
                                    )
                                }
                            }

                            // Botão de Gravação e Transcrição por Voz (exclusivo para Preventiva neste campo)
                            if (isPreventiveOrder && order.status != "finalizada") {
                                Spacer(modifier = Modifier.height(10.dp))

                                Row(
                                    modifier = Modifier.fillMaxWidth(),
                                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Button(
                                        onClick = { toggleVoiceReportRecording() },
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .height(44.dp),
                                        shape = RoundedCornerShape(10.dp),
                                        colors = ButtonDefaults.buttonColors(
                                            containerColor = if (isRecordingReportAudio) Color(0xFFDC2626) else BluePrimary,
                                            contentColor = Color.White
                                        ),
                                        contentPadding = PaddingValues(horizontal = 14.dp, vertical = 8.dp)
                                    ) {
                                        Icon(
                                            imageVector = if (isRecordingReportAudio) Icons.Default.Stop else Icons.Default.Mic,
                                            contentDescription = if (isRecordingReportAudio) "Parar gravação" else "Gravar áudio",
                                            modifier = Modifier.size(18.dp)
                                        )
                                        Spacer(modifier = Modifier.width(8.dp))
                                        Text(
                                            text = if (isRecordingReportAudio) {
                                                "PARAR E TRANSCREVER ($minutesStr:$secondsStr)"
                                            } else {
                                                "GRAVAR ÁUDIO PARA TRANSCREVER"
                                            },
                                            fontWeight = FontWeight.Black,
                                            fontSize = 11.sp
                                        )
                                    }
                                }

                                if (isRecordingReportAudio) {
                                    Spacer(modifier = Modifier.height(8.dp))
                                    Surface(
                                        modifier = Modifier.fillMaxWidth(),
                                        shape = RoundedCornerShape(10.dp),
                                        color = Color(0xFFFEF2F2),
                                        border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFFECACA))
                                    ) {
                                        Column(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .padding(horizontal = 12.dp, vertical = 9.dp)
                                        ) {
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                modifier = Modifier.fillMaxWidth()
                                            ) {
                                                Row(verticalAlignment = Alignment.CenterVertically) {
                                                    Box(
                                                        modifier = Modifier
                                                            .size(8.dp)
                                                            .clip(CircleShape)
                                                            .background(Color(0xFFDC2626))
                                                    )
                                                    Spacer(modifier = Modifier.width(8.dp))
                                                    Text(
                                                        text = "OUVINDO... FALE O RELATÓRIO TÉCNICO",
                                                        fontSize = 10.sp,
                                                        fontWeight = FontWeight.Black,
                                                        color = Color(0xFF991B1B)
                                                    )
                                                }

                                                // Indicador visual simples de intensidade do microfone
                                                Row(
                                                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                                                    verticalAlignment = Alignment.CenterVertically
                                                ) {
                                                    val barWeights = listOf(0.35f, 0.7f, 1.0f, 0.65f, 0.4f)
                                                    barWeights.forEach { weight ->
                                                        val barHeight = (6f + (voiceAudioLevel * 12f * weight)).dp
                                                        Box(
                                                            modifier = Modifier
                                                                .width(3.dp)
                                                                .height(barHeight)
                                                                .clip(RoundedCornerShape(2.dp))
                                                                .background(Color(0xFFDC2626))
                                                        )
                                                    }
                                                }
                                            }

                                            if (partialVoiceTranscript.isNotBlank()) {
                                                Spacer(modifier = Modifier.height(6.dp))
                                                Text(
                                                    text = "\"$partialVoiceTranscript\"",
                                                    fontSize = 11.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    color = Color(0xFF7F1D1D)
                                                )
                                            }
                                        }
                                    }
                                }
                            }

                            Spacer(modifier = Modifier.height(10.dp))

                            OutlinedTextField(
                                value = uiState.routeNotes,
                                onValueChange = { viewModel.updateRouteNotes(it.uppercase(Locale.getDefault())) },
                                placeholder = {
                                    Text(
                                        if (isPreventiveOrder) {
                                            "Digite ou grave um áudio para transcrever o relatório técnico completo desta visita (suporta textos longos)..."
                                        } else {
                                            "Anote observações internas entre os setores sobre esta O.S. (não sai na folha de impressão)..."
                                        },
                                        fontSize = 11.sp
                                    )
                                },
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .heightIn(min = 140.dp),
                                shape = RoundedCornerShape(12.dp),
                                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                enabled = order.status != "finalizada",
                                minLines = 5,
                                maxLines = Int.MAX_VALUE,
                                supportingText = {
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.SpaceBetween
                                    ) {
                                        Text(
                                            text = "Campo expansível para relatórios extensos",
                                            fontSize = 10.sp,
                                            color = TextSecondary
                                        )
                                        Text(
                                            text = "${uiState.routeNotes.length} caracteres",
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = BluePrimary
                                        )
                                    }
                                },
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = Color(0xFFF8FAFC),
                                    unfocusedContainerColor = Color(0xFFF8FAFC)
                                )
                            )
                        }
                    }
                }

                // SEÇÃO DO RESPONSÁVEL DO CLIENTE E ASSINATURA DIGITAL (Fim da Folha de Atendimento)
                item {
                    val isPreventiveOrder = order.type.contains("PREVENTIVA", ignoreCase = true) ||
                        order.id.startsWith("PREV_")
                    val isReadOnly = order.status == "finalizada"
                    val nameLen = uiState.fiscalName.trim().length
                    val docLen = uiState.fiscalDoc.trim().length
                    val roleLen = uiState.fiscalRole.trim().length
                    val contactLen = uiState.fiscalContact.trim().length

                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = Color.White),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                    ) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Box(
                                    modifier = Modifier
                                        .size(32.dp)
                                        .clip(RoundedCornerShape(8.dp))
                                        .background(BluePrimary.copy(alpha = 0.12f)),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.Badge,
                                        contentDescription = null,
                                        tint = BluePrimary,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                                Spacer(modifier = Modifier.width(10.dp))
                                Column {
                                    Text(
                                        text = "RESPONSÁVEL / FISCAL DO CLIENTE",
                                        fontWeight = FontWeight.Black,
                                        fontSize = 13.sp,
                                        color = TextPrimary
                                    )
                                    Text(
                                        text = "Todos os campos abaixo são obrigatórios (mín. 4 caracteres cada) + assinatura",
                                        fontSize = 10.sp,
                                        color = TextSecondary
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(14.dp))

                            // Campo 1: Nome do Responsável / Fiscal
                            OutlinedTextField(
                                value = uiState.fiscalName,
                                onValueChange = { viewModel.updateFiscalName(it.uppercase(Locale.getDefault())) },
                                label = { Text("Nome Completo do Responsável / Fiscal *", fontSize = 11.sp) },
                                placeholder = { Text("Ex: JOÃO CARLOS SILVA", fontSize = 11.sp) },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(10.dp),
                                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                singleLine = true,
                                enabled = !isReadOnly,
                                isError = !isReadOnly && nameLen in 1..3,
                                supportingText = if (!isReadOnly && nameLen < 4) {
                                    {
                                        Text(
                                            text = if (nameLen == 0) "Obrigatório (mínimo de 4 caracteres)" else "Faltam ${4 - nameLen} caractere(s) (mínimo 4)",
                                            fontSize = 10.sp,
                                            color = if (nameLen == 0) Color(0xFFB45309) else Color(0xFFDC2626)
                                        )
                                    }
                                } else null,
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = Color.White,
                                    unfocusedContainerColor = Color.White
                                )
                            )

                            Spacer(modifier = Modifier.height(8.dp))

                            // Campo 2: Matrícula ou CPF do Responsável / Fiscal
                            OutlinedTextField(
                                value = uiState.fiscalDoc,
                                onValueChange = { viewModel.updateFiscalDoc(it.uppercase(Locale.getDefault())) },
                                label = { Text("Matrícula ou CPF do Responsável *", fontSize = 11.sp) },
                                placeholder = { Text("Ex: 123456 ou 000.000.000-00", fontSize = 11.sp) },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(10.dp),
                                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                singleLine = true,
                                enabled = !isReadOnly,
                                isError = !isReadOnly && docLen in 1..3,
                                supportingText = if (!isReadOnly && docLen < 4) {
                                    {
                                        Text(
                                            text = if (docLen == 0) "Obrigatório (mínimo de 4 caracteres)" else "Faltam ${4 - docLen} caractere(s) (mínimo 4)",
                                            fontSize = 10.sp,
                                            color = if (docLen == 0) Color(0xFFB45309) else Color(0xFFDC2626)
                                        )
                                    }
                                } else null,
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = Color.White,
                                    unfocusedContainerColor = Color.White
                                )
                            )

                            Spacer(modifier = Modifier.height(8.dp))

                            // Campo 3: Função do Responsável / Fiscal
                            OutlinedTextField(
                                value = uiState.fiscalRole,
                                onValueChange = { viewModel.updateFiscalRole(it.uppercase(Locale.getDefault())) },
                                label = { Text(if (isPreventiveOrder) "Função *" else "Função", fontSize = 11.sp) },
                                placeholder = { Text("Ex: GERENTE / FISCAL DE CONTRATO", fontSize = 11.sp) },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(10.dp),
                                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                singleLine = true,
                                enabled = !isReadOnly,
                                isError = !isReadOnly && isPreventiveOrder && roleLen in 1..3,
                                supportingText = if (!isReadOnly && isPreventiveOrder && roleLen < 4) {
                                    {
                                        Text(
                                            text = if (roleLen == 0) "Obrigatório (mínimo de 4 caracteres)" else "Faltam ${4 - roleLen} caractere(s) (mínimo 4)",
                                            fontSize = 10.sp,
                                            color = if (roleLen == 0) Color(0xFFB45309) else Color(0xFFDC2626)
                                        )
                                    }
                                } else null,
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = Color.White,
                                    unfocusedContainerColor = Color.White
                                )
                            )

                            Spacer(modifier = Modifier.height(8.dp))

                            // Campo 4: E-mail / Contato do Responsável / Fiscal
                            OutlinedTextField(
                                value = uiState.fiscalContact,
                                onValueChange = { viewModel.updateFiscalContact(it.uppercase(Locale.getDefault())) },
                                label = { Text(if (isPreventiveOrder) "E-mail / Contato *" else "E-mail / Contato", fontSize = 11.sp) },
                                placeholder = { Text("Ex: FISCAL@EMPRESA.COM OU (82) 99999-9999", fontSize = 11.sp) },
                                modifier = Modifier.fillMaxWidth(),
                                shape = RoundedCornerShape(10.dp),
                                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters),
                                singleLine = true,
                                enabled = !isReadOnly,
                                isError = !isReadOnly && isPreventiveOrder && contactLen in 1..3,
                                supportingText = if (!isReadOnly && isPreventiveOrder && contactLen < 4) {
                                    {
                                        Text(
                                            text = if (contactLen == 0) "Obrigatório (mínimo de 4 caracteres)" else "Faltam ${4 - contactLen} caractere(s) (mínimo 4)",
                                            fontSize = 10.sp,
                                            color = if (contactLen == 0) Color(0xFFB45309) else Color(0xFFDC2626)
                                        )
                                    }
                                } else null,
                                colors = OutlinedTextFieldDefaults.colors(
                                    focusedContainerColor = Color.White,
                                    unfocusedContainerColor = Color.White
                                )
                            )

                            Spacer(modifier = Modifier.height(14.dp))

                            // Campo 3: Área de Assinatura Digital
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(
                                        imageVector = Icons.Default.Draw,
                                        contentDescription = null,
                                        tint = BluePrimary,
                                        modifier = Modifier.size(16.dp)
                                    )
                                    Spacer(modifier = Modifier.width(6.dp))
                                    Text(
                                        text = "Assinatura Digital do Responsável",
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 12.sp,
                                        color = TextPrimary
                                    )
                                }

                                if (signaturePaths.isNotEmpty() || uiState.hasSignature) {
                                    Text(
                                        text = "✓ Assinatura Coletada",
                                        fontWeight = FontWeight.Black,
                                        fontSize = 11.sp,
                                        color = Color(0xFF059669)
                                    )
                                }
                            }

                            Spacer(modifier = Modifier.height(8.dp))

                            val sigPath = order.clientSignaturePath
                            if (order.status == "finalizada" && !sigPath.isNullOrBlank()) {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(140.dp)
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(Color(0xFFFAFAFA))
                                        .border(1.dp, Color(0xFFCBD5E1), RoundedCornerShape(12.dp)),
                                    contentAlignment = Alignment.Center
                                ) {
                                    AsyncImage(
                                        model = File(sigPath),
                                        contentDescription = "Assinatura Registrada",
                                        modifier = Modifier.fillMaxSize()
                                    )
                                }
                            } else {
                                SignaturePad(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(190.dp),
                                    paths = signaturePaths,
                                    onSignatureChanged = { hasSig ->
                                        viewModel.updateHasSignature(hasSig)
                                    }
                                )
                            }

                            if (order.status == "finalizada" || !order.completionDate.isNullOrBlank() || !order.clientSignatureDate.isNullOrBlank()) {
                                Spacer(modifier = Modifier.height(14.dp))
                                Card(
                                    modifier = Modifier.fillMaxWidth(),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = CardDefaults.cardColors(containerColor = Color(0xFFF8FAFC)),
                                    border = androidx.compose.foundation.BorderStroke(1.dp, Color(0xFFE2E8F0))
                                ) {
                                    Column(modifier = Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                        Text(
                                            text = "REGISTRO DE AUDITORIA OPERACIONAL",
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.Black,
                                            color = Color(0xFF64748B),
                                            letterSpacing = 0.5.sp
                                        )

                                        // Hora da Finalização
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(8.dp))
                                                .background(Color.White)
                                                .border(1.dp, Color(0xFFE0E7FF), RoundedCornerShape(8.dp))
                                                .padding(horizontal = 10.dp, vertical = 8.dp),
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .size(8.dp)
                                                    .clip(RoundedCornerShape(4.dp))
                                                    .background(Color(0xFF6366F1))
                                            )
                                            Spacer(modifier = Modifier.width(8.dp))
                                            Column {
                                                Text(
                                                    text = "HORA DA FINALIZAÇÃO",
                                                    fontSize = 9.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    color = Color(0xFF64748B)
                                                )
                                                Text(
                                                    text = com.lefrio.atendimento.util.DateTimeUtils.formatDetailedTimestamp(order.completionDate).ifBlank { "Registrada nesta finalização" },
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.Black,
                                                    color = Color(0xFF312E81)
                                                )
                                            }
                                        }

                                        // Hora da Assinatura do Cliente
                                        Row(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .clip(RoundedCornerShape(8.dp))
                                                .background(Color.White)
                                                .border(1.dp, Color(0xFFD1FAE5), RoundedCornerShape(8.dp))
                                                .padding(horizontal = 10.dp, vertical = 8.dp),
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Box(
                                                modifier = Modifier
                                                    .size(8.dp)
                                                    .clip(RoundedCornerShape(4.dp))
                                                    .background(Color(0xFF10B981))
                                            )
                                            Spacer(modifier = Modifier.width(8.dp))
                                            Column {
                                                Text(
                                                    text = "HORA DA ASSINATURA DO CLIENTE",
                                                    fontSize = 9.sp,
                                                    fontWeight = FontWeight.Bold,
                                                    color = Color(0xFF64748B)
                                                )
                                                Text(
                                                    text = com.lefrio.atendimento.util.DateTimeUtils.formatDetailedTimestamp(order.clientSignatureDate).ifBlank { "Registrada na colheita digital" },
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.Black,
                                                    color = Color(0xFF065F46)
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                // SEÇÃO FINAL ESTÁTICA (APÓS ASSINATURA DO CLIENTE): Avisos de Pendência e Botão de Finalização
                item(key = "finalization_footer_section") {
                    val isFinalized = order.status == "finalizada" || order.status == "pre_finalizada"
                    val isPreventiveOrder = order.type.contains("PREVENTIVA", ignoreCase = true) ||
                        order.id.startsWith("PREV_")
                    val requiresChecklist = isPreventiveOrder || uiState.totalCount > 0

                    val minFiscalChars = 4
                    val isFiscalNameValid = uiState.fiscalName.trim().length >= minFiscalChars
                    val isFiscalDocValid = uiState.fiscalDoc.trim().length >= minFiscalChars
                    val isFiscalRoleValid = !isPreventiveOrder || uiState.fiscalRole.trim().length >= minFiscalChars
                    val isFiscalContactValid = !isPreventiveOrder || uiState.fiscalContact.trim().length >= minFiscalChars
                    val isSignatureValid = signaturePaths.isNotEmpty() || !order.clientSignaturePath.isNullOrBlank()
                    val isChecklistValid = !requiresChecklist || uiState.completedCount > 0

                    val missingRequirements = buildList {
                        if (!isChecklistValid) add("Ao menos 1 máquina")
                        if (!isFiscalNameValid) add("Nome do fiscal (mín. 4)")
                        if (!isFiscalDocValid) add("Matrícula/CPF (mín. 4)")
                        if (!isFiscalRoleValid) add("Função (mín. 4)")
                        if (!isFiscalContactValid) add("E-mail/Contato (mín. 4)")
                        if (!isSignatureValid) add("Assinatura digital")
                    }

                    val isFormValid = missingRequirements.isEmpty()

                    Card(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 8.dp)
                            .navigationBarsPadding(),
                        shape = RoundedCornerShape(16.dp),
                        colors = CardDefaults.cardColors(containerColor = Color.White),
                        elevation = CardDefaults.cardElevation(defaultElevation = 2.dp)
                    ) {
                        Column(modifier = Modifier.padding(16.dp)) {
                            if (isFinalized) {
                                val isSynced = order.isSyncedWithServer
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(48.dp)
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(if (isSynced) Color(0xFFD1FAE5) else Color(0xFFFEF3C7)),
                                    contentAlignment = Alignment.Center
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            imageVector = if (isSynced) Icons.Default.CloudDone else Icons.Default.CloudUpload,
                                            contentDescription = null,
                                            tint = if (isSynced) Color(0xFF059669) else Color(0xFFD97706),
                                            modifier = Modifier.size(20.dp)
                                        )
                                        Spacer(modifier = Modifier.width(8.dp))
                                        Text(
                                            text = if (isSynced) "FINALIZADO E ENVIADO AO SERVIDOR" else "SALVO NO APARELHO • AGUARDANDO INTERNET",
                                            fontWeight = FontWeight.Black,
                                            fontSize = 11.sp,
                                            color = if (isSynced) Color(0xFF065F46) else Color(0xFF92400E)
                                        )
                                    }
                                }
                            } else {
                                if (missingRequirements.isNotEmpty()) {
                                    Text(
                                        text = "Para finalizar, preencha: ${missingRequirements.joinToString(" • ")}",
                                        fontSize = 11.sp,
                                        fontWeight = FontWeight.Bold,
                                        color = Color(0xFFB45309),
                                        modifier = Modifier.padding(bottom = 10.dp)
                                    )
                                }

                                Button(
                                    onClick = {
                                        if (isRecordingReportAudio) {
                                            voiceTranscriber.stop()
                                        }
                                        viewModel.finalizeOrder(context, signaturePaths)
                                    },
                                    enabled = isFormValid && !uiState.isFinalizing,
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(50.dp),
                                    shape = RoundedCornerShape(12.dp),
                                    colors = ButtonDefaults.buttonColors(
                                        containerColor = if (isFormValid) Color(0xFF059669) else Color(0xFFCBD5E1),
                                        contentColor = Color.White
                                    )
                                ) {
                                    if (uiState.isFinalizing) {
                                        CircularProgressIndicator(
                                            modifier = Modifier.size(20.dp),
                                            color = Color.White,
                                            strokeWidth = 2.dp
                                        )
                                        Spacer(modifier = Modifier.width(8.dp))
                                        Text("FINALIZANDO E GRAVANDO...", fontWeight = FontWeight.Black, fontSize = 12.sp)
                                    } else {
                                        Icon(imageVector = Icons.Default.Check, contentDescription = null, modifier = Modifier.size(18.dp))
                                        Spacer(modifier = Modifier.width(8.dp))
                                        Text(
                                            text = "FINALIZAR ATENDIMENTO",
                                            fontWeight = FontWeight.Black,
                                            fontSize = 12.sp,
                                            letterSpacing = 0.5.sp
                                        )
                                    }
                                }

                                if (!isFormValid) {
                                    Spacer(modifier = Modifier.height(8.dp))
                                    val pendingShortList = buildList {
                                        if (!isFiscalNameValid) add("Nome")
                                        if (!isFiscalDocValid) add("Matrícula/CPF")
                                        if (!isFiscalRoleValid) add("Função")
                                        if (!isFiscalContactValid) add("E-mail/Contato")
                                        if (!isSignatureValid) add("Assinatura")
                                        if (!isChecklistValid) add("Atender ≥1 máquina")
                                    }.joinToString(", ")

                                    if (pendingShortList.isNotBlank()) {
                                        Text(
                                            text = "Pendente para liberar finalização: $pendingShortList",
                                            fontSize = 10.sp,
                                            fontWeight = FontWeight.Bold,
                                            color = Color(0xFFDC2626)
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // Diálogo Seguro de Escolha da Imagem (Tirar Foto ou Galeria)
    if (showPhotoSourceDialog) {
        AlertDialog(
            onDismissRequest = { showPhotoSourceDialog = false },
            title = {
                Text(
                    text = if (photoTargetIsOther) "Anexar Foto de Observação" else "Anexar Evidência da Máquina",
                    fontWeight = FontWeight.Black,
                    fontSize = 15.sp,
                    color = TextPrimary
                )
            },
            text = {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        text = "Escolha como deseja anexar a foto:",
                        fontSize = 12.sp,
                        color = TextSecondary
                    )
                    Spacer(modifier = Modifier.height(14.dp))

                    // Opção 1: Câmera
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable {
                                showPhotoSourceDialog = false
                                launchCameraSafely()
                            }
                            .padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.CameraAlt,
                            contentDescription = "Câmera",
                            tint = BluePrimary,
                            modifier = Modifier.size(20.dp)
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        Text(
                            text = "Tirar Foto com a Câmera",
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp,
                            color = TextPrimary
                        )
                    }

                    Spacer(modifier = Modifier.height(6.dp))

                    // Opção 2: Galeria
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(10.dp))
                            .clickable {
                                showPhotoSourceDialog = false
                                try {
                                    galleryLauncher.launch("image/*")
                                } catch (e: Exception) {
                                    Toast.makeText(context, "Erro ao abrir galeria: ${e.message}", Toast.LENGTH_SHORT).show()
                                }
                            }
                            .padding(12.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = Icons.Default.PhotoLibrary,
                            contentDescription = "Galeria",
                            tint = Color(0xFF059669),
                            modifier = Modifier.size(20.dp)
                        )
                        Spacer(modifier = Modifier.width(12.dp))
                        Text(
                            text = "Escolher Imagem da Galeria",
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp,
                            color = TextPrimary
                        )
                    }
                }
            },
            confirmButton = {},
            dismissButton = {
                TextButton(onClick = { showPhotoSourceDialog = false }) {
                    Text(text = "Cancelar", fontWeight = FontWeight.Bold, color = TextSecondary)
                }
            },
            shape = RoundedCornerShape(18.dp),
            containerColor = Color.White
        )
    }
}
