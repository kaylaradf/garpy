package com.garp.tracker.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import com.garp.tracker.ui.theme.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

private val WIB_ZONE = ZoneId.of("Asia/Jakarta")
private val WIB_TIME_FMT = DateTimeFormatter.ofPattern("HH:mm").withZone(WIB_ZONE)
private val WIB_DATETIME_FMT = DateTimeFormatter.ofPattern("dd MMM, HH:mm").withZone(WIB_ZONE)

fun formatEta(sec: Long?): String = when {
    sec == null -> "—"
    sec <= 0 -> "Tiba"
    sec < 60 -> "$sec dtk"
    else -> "${(sec + 30) / 60} mnt"
}

fun formatWibTime(iso: String?): String =
    runCatching { if (iso.isNullOrBlank()) "—" else "${WIB_TIME_FMT.format(Instant.parse(iso))} WIB" }
        .getOrDefault(iso ?: "—")

fun formatWibDateTime(iso: String?): String =
    runCatching { if (iso.isNullOrBlank()) "—" else "${WIB_DATETIME_FMT.format(Instant.parse(iso))} WIB" }
        .getOrDefault(iso ?: "—")

fun statusStyle(status: String?): Pair<Color, String> = when (status) {
    "prepare" -> AmberAccent to "Disiapkan"
    "allocated" -> BlueAccent to "Driver ke resto"
    "ontheway" -> EmeraldLight to "Melaju"
    "completed", "delivered" -> BlueAccent to "Tiba"
    "cancelled" -> RedAccent to "Batal"
    "expired" -> Color(0xFF6B7280) to "Expired"
    else -> Color(0xFF6B7280) to (status ?: "—")
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GarpApp(
    initialLink: String?,
    onConsumeInitialLink: () -> Unit,
    serverUrl: String,
    onServerUrlChange: (String) -> Unit,
    isDark: Boolean,
    onToggleTheme: () -> Unit,
) {
    val vm = remember(serverUrl) { GarpViewModel(serverUrl) }
    val nav = rememberNavController()
    val backStack by nav.currentBackStackEntryAsState()
    val currentRoute = backStack?.destination?.route ?: "map"

    var showServerDialog by remember { mutableStateOf(false) }
    var showAddDialog by remember { mutableStateOf(false) }
    var addInput by remember { mutableStateOf("") }

    // Auto-submit shared Grab link received via Android Share Intent
    LaunchedEffect(initialLink) {
        if (!initialLink.isNullOrBlank()) {
            vm.addOrder(initialLink) { newId ->
                vm.selectOrder(newId)
                nav.navigate("map") { launchSingleTop = true }
            }
            onConsumeInitialLink()
        }
    }

    val activeCount = vm.state.activeOrders.size

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("GARP", fontWeight = FontWeight.Bold)
                        if (activeCount > 0) {
                            Badge(containerColor = MaterialTheme.colorScheme.primary) {
                                Text("$activeCount aktif")
                            }
                        }
                    }
                },
                actions = {
                    IconButton(onClick = { vm.toggleDemo() }) {
                        Icon(
                            imageVector = if (vm.state.hasDemo) Icons.Outlined.StopCircle else Icons.Outlined.PlayCircle,
                            contentDescription = "Simulasi multi-order",
                        )
                    }
                    IconButton(onClick = onToggleTheme) {
                        Icon(
                            imageVector = if (isDark) Icons.Outlined.LightMode else Icons.Outlined.DarkMode,
                            contentDescription = "Ganti tema Light/Dark",
                        )
                    }
                    IconButton(onClick = { showServerDialog = true }) {
                        Icon(Icons.Outlined.Settings, contentDescription = "URL Server")
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(
                    containerColor = MaterialTheme.colorScheme.surface,
                ),
            )
        },
        bottomBar = {
            NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                NavigationBarItem(
                    selected = currentRoute == "map",
                    onClick = { nav.navigate("map") { launchSingleTop = true } },
                    icon = { Icon(Icons.Outlined.Map, contentDescription = "Peta") },
                    label = { Text("Peta") },
                )
                NavigationBarItem(
                    selected = currentRoute == "orders",
                    onClick = { nav.navigate("orders") { launchSingleTop = true } },
                    icon = { Icon(Icons.Outlined.ReceiptLong, contentDescription = "Pesanan") },
                    label = { Text("Pesanan") },
                )
                NavigationBarItem(
                    selected = currentRoute == "analytics",
                    onClick = { nav.navigate("analytics") { launchSingleTop = true } },
                    icon = { Icon(Icons.Outlined.BarChart, contentDescription = "Analitik") },
                    label = { Text("Analitik") },
                )
                NavigationBarItem(
                    selected = false,
                    onClick = { showAddDialog = true },
                    icon = { Icon(Icons.Outlined.AddLink, contentDescription = "Tempel Link") },
                    label = { Text("Tempel") },
                )
            }
        },
    ) { pad ->
        Box(Modifier.fillMaxSize().padding(pad)) {
            NavHost(navController = nav, startDestination = "map") {
                composable("map") {
                    MapScreen(
                        vm = vm,
                        onOpenDetail = { id ->
                            vm.loadDetail(id)
                            nav.navigate("detail/$id")
                        },
                        onAddClick = { showAddDialog = true },
                    )
                }
                composable("orders") {
                    OrdersScreen(
                        vm = vm,
                        onOpenDetail = { id ->
                            vm.loadDetail(id)
                            nav.navigate("detail/$id")
                        },
                        onFocusMap = { id ->
                            vm.selectOrder(id)
                            nav.navigate("map") { launchSingleTop = true }
                        },
                    )
                }
                composable("analytics") {
                    AnalyticsScreen(vm = vm)
                }
                composable("detail/{id}") { entry ->
                    val id = entry.arguments?.getString("id") ?: return@composable
                    OrderDetailScreen(
                        vm = vm,
                        orderId = id,
                        onBack = { nav.popBackStack() },
                    )
                }
            }
        }
    }

    if (showAddDialog) {
        AlertDialog(
            onDismissRequest = { showAddDialog = false },
            title = { Text("Tempel Share Link Grab") },
            text = {
                OutlinedTextField(
                    value = addInput,
                    onValueChange = { addInput = it },
                    label = { Text("Teks / link GrabFood") },
                    placeholder = { Text("https://app.grab.com/s/...") },
                    minLines = 3,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(
                    onClick = {
                        val text = addInput.trim()
                        if (text.isNotEmpty()) {
                            vm.addOrder(text) { id ->
                                vm.selectOrder(id)
                                nav.navigate("map") { launchSingleTop = true }
                            }
                            addInput = ""
                            showAddDialog = false
                        }
                    },
                ) { Text("Pantau") }
            },
            dismissButton = {
                TextButton(onClick = { showAddDialog = false }) { Text("Batal") }
            },
        )
    }

    if (showServerDialog) {
        var urlDraft by remember(serverUrl) { mutableStateOf(serverUrl) }
        AlertDialog(
            onDismissRequest = { showServerDialog = false },
            title = { Text("Alamat Server GARP") },
            text = {
                OutlinedTextField(
                    value = urlDraft,
                    onValueChange = { urlDraft = it },
                    label = { Text("Base URL (port 3000)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth(),
                )
            },
            confirmButton = {
                Button(onClick = {
                    if (urlDraft.isNotBlank()) onServerUrlChange(urlDraft)
                    showServerDialog = false
                }) { Text("Simpan") }
            },
            dismissButton = {
                TextButton(onClick = { showServerDialog = false }) { Text("Batal") }
            },
        )
    }
}
