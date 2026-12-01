package com.garp.tracker.ui.theme

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

val EmeraldLight = Color(0xFF009E52)
val EmeraldDark = Color(0xFF10B981)
val AmberAccent = Color(0xFFD97706)
val BlueAccent = Color(0xFF2563EB)
val RedAccent = Color(0xFFDC2626)
val TealAccent = Color(0xFF0891B2)
val OrangeAccent = Color(0xFFEA580C)

val OrderPalette = listOf(
    EmeraldLight,
    BlueAccent,
    AmberAccent,
    TealAccent,
    OrangeAccent,
    RedAccent,
)

private val LightColors = lightColorScheme(
    primary = EmeraldLight,
    onPrimary = Color.White,
    secondary = BlueAccent,
    background = Color(0xFFF5F6F8),
    onBackground = Color(0xFF111827),
    surface = Color.White,
    onSurface = Color(0xFF111827),
    surfaceVariant = Color(0xFFF0F2F5),
    onSurfaceVariant = Color(0xFF6B7280),
    outline = Color(0x180F172A),
    error = RedAccent,
)

private val DarkColors = darkColorScheme(
    primary = EmeraldDark,
    onPrimary = Color(0xFF042216),
    secondary = Color(0xFF3B82F6),
    background = Color(0xFF0D1117),
    onBackground = Color(0xFFF0F6FC),
    surface = Color(0xFF151B23),
    onSurface = Color(0xFFF0F6FC),
    surfaceVariant = Color(0xFF1C2430),
    onSurfaceVariant = Color(0xFF8B949E),
    outline = Color(0x22F0F6FC),
    error = Color(0xFFF87171),
)

private val GarpTypography = Typography(
    titleLarge = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Bold, fontSize = 22.sp),
    titleMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.SemiBold, fontSize = 16.sp),
    bodyMedium = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Normal, fontSize = 14.sp),
    labelSmall = TextStyle(fontFamily = FontFamily.SansSerif, fontWeight = FontWeight.Medium, fontSize = 11.sp),
)

@Composable
fun GarpTheme(
    darkTheme: Boolean = isSystemInDarkTheme(),
    content: @Composable () -> Unit,
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColors else LightColors,
        typography = GarpTypography,
        content = content,
    )
}
