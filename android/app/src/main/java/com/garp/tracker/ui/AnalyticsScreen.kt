package com.garp.tracker.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.garp.tracker.ui.theme.*
import java.text.NumberFormat
import java.util.Locale

@Composable
fun AnalyticsScreen(vm: GarpViewModel) {
    val stats = vm.state.stats
    val colors = MaterialTheme.colorScheme
    val rpFmt = NumberFormat.getInstance(Locale("id", "ID"))

    Column(
        Modifier
            .fillMaxSize()
            .background(colors.background)
            .verticalScroll(rememberScrollState())
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("Analitik", style = MaterialTheme.typography.titleLarge)

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatCard("Hari ini (WIB)", "${stats?.todayCount ?: 0}", colors.primary, Modifier.weight(1f))
            StatCard("Aktif", "${stats?.active ?: 0}", AmberAccent, Modifier.weight(1f))
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatCard("Total", "${stats?.total ?: 0}", BlueAccent, Modifier.weight(1f))
            StatCard("Rata-rata ETA", formatEta(stats?.avgEtaSeconds), TealAccent, Modifier.weight(1f))
        }

        Surface(
            color = colors.surface,
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, colors.outline),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(16.dp)) {
                Text("Estimasi Nilai Total", color = colors.onSurfaceVariant, fontSize = 12.sp)
                Spacer(Modifier.height(4.dp))
                Text(
                    "Rp ${rpFmt.format(stats?.value ?: 0L)}",
                    fontSize = 24.sp,
                    fontWeight = FontWeight.Bold,
                    color = colors.primary,
                )
                Text(
                    "${stats?.completed ?: 0} selesai · ${stats?.cancelled ?: 0} batal",
                    color = colors.onSurfaceVariant,
                    fontSize = 12.sp,
                )
            }
        }

        // True Status Distribution (fixes old bug that passed daily date keys to statusStyle)
        Text("Distribusi status", style = MaterialTheme.typography.titleMedium)
        val breakdown = stats?.statusBreakdown ?: emptyMap()
        val total = (stats?.total ?: 0).coerceAtLeast(1)
        Surface(
            color = colors.surface,
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, colors.outline),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                listOf("ontheway", "prepare", "completed", "cancelled", "expired").forEach { key ->
                    val count = breakdown[key] ?: 0
                    val (color, label) = statusStyle(key)
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(label, color = colors.onSurfaceVariant, fontSize = 12.sp, modifier = Modifier.width(84.dp))
                        Box(
                            Modifier
                                .weight(1f)
                                .height(8.dp)
                                .clip(RoundedCornerShape(4.dp))
                                .background(colors.surfaceVariant)
                        ) {
                            Box(
                                Modifier
                                    .fillMaxHeight()
                                    .fillMaxWidth(count.toFloat() / total)
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(color)
                            )
                        }
                        Spacer(Modifier.width(8.dp))
                        Text("$count", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
        }

        // Top Merchants
        Text("Paling sering dipesan", style = MaterialTheme.typography.titleMedium)
        val top = stats?.topMerchants?.take(5) ?: emptyList()
        Surface(
            color = colors.surface,
            shape = RoundedCornerShape(14.dp),
            border = BorderStroke(1.dp, colors.outline),
            modifier = Modifier.fillMaxWidth(),
        ) {
            Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                if (top.isEmpty()) {
                    Text("Belum ada data merchant.", color = colors.onSurfaceVariant, fontSize = 13.sp)
                } else {
                    val maxCount = top.first().count.coerceAtLeast(1)
                    top.forEachIndexed { idx, m ->
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("${idx + 1}.", color = colors.onSurfaceVariant, fontSize = 12.sp, modifier = Modifier.width(22.dp))
                            Text(
                                m.name,
                                fontSize = 13.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f),
                            )
                            Spacer(Modifier.width(8.dp))
                            Box(
                                Modifier
                                    .width(64.dp)
                                    .height(7.dp)
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(colors.surfaceVariant)
                            ) {
                                Box(
                                    Modifier
                                        .fillMaxHeight()
                                        .fillMaxWidth(m.count.toFloat() / maxCount)
                                        .clip(RoundedCornerShape(4.dp))
                                        .background(colors.primary)
                                )
                            }
                            Spacer(Modifier.width(8.dp))
                            Text("${m.count}×", fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun StatCard(label: String, value: String, color: Color, modifier: Modifier = Modifier) {
    val colors = MaterialTheme.colorScheme
    Surface(
        color = colors.surface,
        shape = RoundedCornerShape(14.dp),
        border = BorderStroke(1.dp, colors.outline),
        modifier = modifier,
    ) {
        Column(Modifier.padding(14.dp)) {
            Text(label, color = colors.onSurfaceVariant, fontSize = 11.sp)
            Spacer(Modifier.height(6.dp))
            Text(value, color = color, fontSize = 24.sp, fontWeight = FontWeight.Bold)
        }
    }
}
