package com.garp.tracker.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.garp.tracker.ui.theme.AmberAccent

@Composable
fun OrderDetailScreen(
    vm: GarpViewModel,
    orderId: String,
    onBack: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val ctx = LocalContext.current
    val order = (if (vm.state.detailOrder?.id == orderId) vm.state.detailOrder else null)
        ?: vm.state.orders.firstOrNull { it.id == orderId }

    Column(
        Modifier
            .fillMaxSize()
            .background(colors.background)
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Kembali")
            }
            Text(
                order?.merchant ?: "Detail Pesanan",
                style = MaterialTheme.typography.titleMedium,
                modifier = Modifier.weight(1f),
            )
            IconButton(onClick = { vm.refreshSingleOrder(orderId) }) {
                Icon(Icons.Outlined.Refresh, contentDescription = "Refresh")
            }
        }

        if (order == null) {
            Text("Pesanan tidak ditemukan.", color = colors.onSurfaceVariant)
            return@Column
        }

        val (stColor, stLabel) = statusStyle(order.status)

        Surface(
            color = colors.surface,
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, colors.outline),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(order.bookingCode ?: order.id, color = colors.onSurfaceVariant, fontSize = 12.sp)
                    Surface(color = stColor.copy(alpha = 0.14f), shape = RoundedCornerShape(999.dp)) {
                        Text(
                            stLabel,
                            color = stColor,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 3.dp),
                        )
                    }
                }
                order.statusMessage?.let { Text(it, fontSize = 13.sp, color = colors.onSurfaceVariant) }
                DetailRow("Estimasi tiba", formatEta(order.etaSeconds))
                if (order.multiStop) {
                    Text("Driver membawa double order (multi-stop)", color = AmberAccent, fontSize = 12.sp)
                }
            }
        }

        Surface(
            color = colors.surface,
            shape = RoundedCornerShape(16.dp),
            border = BorderStroke(1.dp, colors.outline),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text("Driver & Tujuan", style = MaterialTheme.typography.titleMedium)
                val driverLabel = listOfNotNull(
                    order.driverName,
                    order.driverRating?.let { "★ %.1f".format(it) },
                ).joinToString(" · ").ifEmpty { "—" }
                DetailRow("Driver", driverLabel)
                DetailRow("Kendaraan", order.driverVehicle)
                DetailRow("Plat", order.driverPlate)
                DetailRow("Tujuan", order.destText)
                DetailRow("Masuk", formatWibDateTime(order.createdAt))
                order.completeTime?.let { DetailRow("Selesai", formatWibDateTime(it)) }
            }
        }

        if (order.events.isNotEmpty()) {
            Surface(
                color = colors.surface,
                shape = RoundedCornerShape(16.dp),
                border = BorderStroke(1.dp, colors.outline),
                modifier = Modifier.fillMaxWidth(),
            ) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Text("Log Aktivitas", style = MaterialTheme.typography.titleMedium)
                    order.events.forEach { ev ->
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            Text(formatWibTime(ev.ts), fontSize = 12.sp, color = colors.onSurfaceVariant)
                            Text(ev.text, fontSize = 12.sp)
                        }
                    }
                }
            }
        }

        if (!order.isDemo && !order.link.isNullOrBlank()) {
            Button(
                onClick = {
                    ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(order.link)))
                },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("Buka Tracking di Grab")
            }
        }
    }
}

@Composable
private fun DetailRow(label: String, value: String?) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
        Text(label, color = MaterialTheme.colorScheme.onSurfaceVariant, fontSize = 13.sp)
        Spacer(Modifier.width(12.dp))
        Text(value ?: "—", fontSize = 13.sp, fontWeight = FontWeight.Medium)
    }
}
