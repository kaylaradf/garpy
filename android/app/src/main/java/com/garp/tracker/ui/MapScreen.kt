package com.garp.tracker.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.garp.tracker.data.Order
import com.garp.tracker.ui.theme.AmberAccent
import com.garp.tracker.ui.theme.OrderPalette

/**
 * Tab Peta Multi-Order:
 * - Menampilkan semua order aktif sekaligus dengan warna unik & polyline jalan aktual.
 * - Klik chip order di atas untuk berganti fokus tanpa kehilangan state order aktif lainnya.
 */
@Composable
fun MapScreen(
    vm: GarpViewModel,
    onOpenDetail: (String) -> Unit,
    onAddClick: () -> Unit,
) {
    val state = vm.state
    val actives = state.activeOrders
    val focused = state.selectedActiveOrder
    val colors = MaterialTheme.colorScheme

    Column(
        Modifier
            .fillMaxSize()
            .background(colors.background)
    ) {
        if (actives.isEmpty()) {
            Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                Surface(
                    color = colors.surface,
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, colors.outline),
                ) {
                    Column(
                        Modifier.padding(24.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text("Tidak ada pengantaran aktif", style = MaterialTheme.typography.titleMedium)
                        Text(
                            "Tempel share link GrabFood atau jalankan simulasi 3 order aktif.",
                            color = colors.onSurfaceVariant,
                            fontSize = 13.sp,
                        )
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            Button(onClick = onAddClick) { Text("Tempel Link") }
                            OutlinedButton(onClick = { vm.toggleDemo() }) { Text("Simulasi") }
                        }
                    }
                }
            }
            return@Column
        }

        // Active Multi-Order Switcher Strip
        Row(
            Modifier
                .fillMaxWidth()
                .background(colors.surface)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 12.dp, vertical = 10.dp),
            horizontalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            actives.forEachIndexed { idx, o ->
                val accent = OrderPalette[idx % OrderPalette.size]
                val isSelected = o.id == focused?.id
                Surface(
                    color = if (isSelected) accent.copy(alpha = 0.14f) else colors.surfaceVariant,
                    shape = RoundedCornerShape(999.dp),
                    border = BorderStroke(if (isSelected) 1.5.dp else 1.dp, if (isSelected) accent else colors.outline),
                    modifier = Modifier.clickable { vm.selectOrder(o.id) },
                ) {
                    Row(
                        Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Box(Modifier.size(8.dp).clip(CircleShape).background(accent))
                        Text(
                            (o.merchant ?: o.id).take(18),
                            fontSize = 12.sp,
                            fontWeight = if (isSelected) FontWeight.Bold else FontWeight.Medium,
                            maxLines = 1,
                        )
                        Text(
                            formatEta(o.etaSeconds),
                            fontSize = 11.sp,
                            color = colors.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        // Multi-Order Route Canvas
        Box(Modifier.fillMaxWidth().weight(1f)) {
            MultiOrderRouteCanvas(
                orders = actives,
                selectedId = focused?.id,
                modifier = Modifier.fillMaxSize(),
            )

            // Focused Inspector Card
            if (focused != null) {
                val selIdx = actives.indexOfFirst { it.id == focused.id }.coerceAtLeast(0)
                val accent = OrderPalette[selIdx % OrderPalette.size]
                val (stColor, stLabel) = statusStyle(focused.status)

                Surface(
                    color = colors.surface.copy(alpha = 0.96f),
                    shape = RoundedCornerShape(16.dp),
                    border = BorderStroke(1.dp, colors.outline),
                    shadowElevation = 6.dp,
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .padding(14.dp)
                        .fillMaxWidth()
                        .clickable { onOpenDetail(focused.id) },
                ) {
                    Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(10.dp).clip(CircleShape).background(accent))
                            Spacer(Modifier.width(8.dp))
                            Column(Modifier.weight(1f)) {
                                Text(
                                    focused.merchant ?: "Menunggu data…",
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    listOfNotNull(focused.driverName, focused.driverPlate)
                                        .joinToString(" · ")
                                        .ifEmpty { "Mencari driver…" },
                                    color = colors.onSurfaceVariant,
                                    fontSize = 12.sp,
                                )
                            }
                            Surface(
                                color = stColor.copy(alpha = 0.14f),
                                shape = RoundedCornerShape(999.dp),
                            ) {
                                Text(
                                    stLabel,
                                    color = stColor,
                                    fontSize = 11.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(horizontal = 9.dp, vertical = 3.dp),
                                )
                            }
                        }

                        Row(
                            Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.Bottom,
                        ) {
                            Column {
                                Text("Estimasi tiba", fontSize = 11.sp, color = colors.onSurfaceVariant)
                                Text(formatEta(focused.etaSeconds), fontSize = 20.sp, fontWeight = FontWeight.Bold)
                                if (focused.multiStop && (focused.etaSeconds ?: 0) > 0) {
                                    Text(
                                        "Double order · ETA ke stop berikutnya",
                                        fontSize = 11.sp,
                                        color = AmberAccent,
                                    )
                                }
                            }
                            Text(
                                "${focused.progress}%",
                                fontWeight = FontWeight.SemiBold,
                                color = colors.onSurfaceVariant,
                            )
                        }

                        LinearProgressIndicator(
                            progress = { (focused.progress / 100f).coerceIn(0f, 1f) },
                            color = accent,
                            trackColor = colors.surfaceVariant,
                            modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(999.dp)),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MultiOrderRouteCanvas(
    orders: List<Order>,
    selectedId: String?,
    modifier: Modifier = Modifier,
) {
    val gridColor = MaterialTheme.colorScheme.outline
    val bgColor = MaterialTheme.colorScheme.surfaceVariant
    val pinBorder = MaterialTheme.colorScheme.surface

    val allPts = buildList {
        orders.forEach { o ->
            if (o.driverLat != null && o.driverLng != null) add(o.driverLat to o.driverLng)
            if (o.destLat != null && o.destLng != null) add(o.destLat to o.destLng)
            o.route?.forEach { if (it.size >= 2) add(it[0] to it[1]) }
        }
    }

    val pad = 0.004
    val minLat = (allPts.minOfOrNull { it.first } ?: -6.23) - pad
    val maxLat = (allPts.maxOfOrNull { it.first } ?: -6.21) + pad
    val minLng = (allPts.minOfOrNull { it.second } ?: 106.80) - pad
    val maxLng = (allPts.maxOfOrNull { it.second } ?: 106.83) + pad

    Canvas(modifier.background(bgColor)) {
        val w = size.width
        val h = size.height

        // Subtle grid
        for (i in 1..6) {
            drawLine(gridColor, Offset(w * i / 7f, 0f), Offset(w * i / 7f, h), strokeWidth = 1f)
            drawLine(gridColor, Offset(0f, h * i / 7f), Offset(w, h * i / 7f), strokeWidth = 1f)
        }

        fun toOffset(lat: Double, lng: Double): Offset {
            val x = ((lng - minLng) / (maxLng - minLng).coerceAtLeast(1e-6)).toFloat().coerceIn(0.08f, 0.92f) * w
            val y = (1f - ((lat - minLat) / (maxLat - minLat).coerceAtLeast(1e-6)).toFloat().coerceIn(0.10f, 0.72f)) * h
            return Offset(x, y)
        }

        // Draw non-selected routes first, then selected route on top
        val ordered = orders.withIndex().sortedBy { it.value.id == selectedId }
        for ((idx, o) in ordered) {
            val color = OrderPalette[idx % OrderPalette.size]
            val isSel = o.id == selectedId
            val alpha = if (isSel) 0.95f else 0.35f

            val routePts = o.route?.mapNotNull { if (it.size >= 2) toOffset(it[0], it[1]) else null }
            if (routePts != null && routePts.size >= 2) {
                val path = Path().apply {
                    moveTo(routePts.first().x, routePts.first().y)
                    routePts.drop(1).forEach { lineTo(it.x, it.y) }
                }
                drawPath(
                    path = path,
                    color = color.copy(alpha = alpha),
                    style = Stroke(width = if (isSel) 9f else 5f, cap = StrokeCap.Round, join = StrokeJoin.Round),
                )
            }

            if (o.destLat != null && o.destLng != null) {
                val dPos = toOffset(o.destLat, o.destLng)
                drawCircle(pinBorder, radius = if (isSel) 13f else 9f, center = dPos)
                drawCircle(color.copy(alpha = alpha), radius = if (isSel) 8f else 5f, center = dPos)
            }

            if (o.driverLat != null && o.driverLng != null) {
                val pos = toOffset(o.driverLat, o.driverLng)
                if (isSel) {
                    drawCircle(color.copy(alpha = 0.22f), radius = 28f, center = pos)
                }
                drawCircle(pinBorder, radius = if (isSel) 17f else 13f, center = pos)
                drawCircle(color, radius = if (isSel) 13f else 9.5f, center = pos)
            }
        }
    }
}
