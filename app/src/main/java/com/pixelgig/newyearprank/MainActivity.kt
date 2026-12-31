package com.pixelgig.newyearprank

import android.Manifest
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.cos
import kotlin.math.sin

class MainActivity : ComponentActivity() {
    private val requestNotifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* optional */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestNotifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }

        val serviceIntent = Intent(this, SirenService::class.java)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(serviceIntent)
        } else {
            startService(serviceIntent)
        }

        setContent {
            val state by SirenService.uiState.collectAsState()

            LaunchedEffect(state.isPlaying) {
                if (state.isPlaying) {
                    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }

            PrankScreen(state = state)
        }
    }
}

@Composable
private fun FestiveFireworksBackground() {
    val transition = rememberInfiniteTransition(label = "fireworks")
    val progress by transition.animateFloat(
        initialValue = 0f,
        targetValue = 1f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 4200, easing = LinearEasing),
            repeatMode = RepeatMode.Restart
        ),
        label = "burst"
    )

    Canvas(modifier = Modifier.fillMaxSize()) {
        val bursts = listOf(
            Triple(Offset(size.width * 0.22f, size.height * 0.20f), Color(0xFFFACC15), 0.0f),
            Triple(Offset(size.width * 0.78f, size.height * 0.25f), Color(0xFF38BDF8), 0.33f),
            Triple(Offset(size.width * 0.50f, size.height * 0.14f), Color(0xFFFB7185), 0.66f),
            Triple(Offset(size.width * 0.18f, size.height * 0.78f), Color(0xFF34D399), 0.50f),
            Triple(Offset(size.width * 0.82f, size.height * 0.74f), Color(0xFFFDE047), 0.18f)
        )

        val particleCount = 14
        val maxRadius = size.minDimension * 0.22f

        for ((center, color, offset) in bursts) {
            val t = (progress + offset) % 1f
            val alpha = (1f - t).coerceIn(0f, 1f) * 0.75f
            val radius = maxRadius * t

            for (i in 0 until particleCount) {
                val angle = (2.0 * Math.PI * i) / particleCount
                val dx = (cos(angle) * radius).toFloat()
                val dy = (sin(angle) * radius).toFloat()
                val dotRadius = (5f * (1f - t) + 1.5f)
                drawCircle(
                    color = color.copy(alpha = alpha),
                    radius = dotRadius,
                    center = Offset(center.x + dx, center.y + dy)
                )
            }
        }
    }
}

@Composable
private fun PrankScreen(state: PrankUiState) {
    val pulseTransition = rememberInfiniteTransition(label = "alertPulse")
    val pulseAlpha by pulseTransition.animateFloat(
        initialValue = 0.25f,
        targetValue = 0.95f,
        animationSpec = infiniteRepeatable(
            animation = tween(durationMillis = 550, easing = FastOutSlowInEasing),
            repeatMode = RepeatMode.Reverse
        ),
        label = "pulseAlpha"
    )

    val backgroundBrush = if (state.isPlaying) {
        Brush.verticalGradient(
            listOf(
                Color(0xFF4A070B).copy(alpha = 0.85f + 0.15f * pulseAlpha),
                Color(0xFF1A0305)
            )
        )
    } else {
        Brush.verticalGradient(listOf(Color(0xFF0F172A), Color(0xFF020617)))
    }
    val accent = if (state.isPlaying) Color(0xFFFF4D4F) else Color(0xFFFACC15)

    val cardModifier = if (state.isPlaying) {
        Modifier
            .fillMaxWidth()
            .padding(24.dp)
            .border(
                width = 2.dp,
                color = Color(0xFFFF4D4F).copy(alpha = pulseAlpha),
                shape = RoundedCornerShape(24.dp)
            )
            .background(Color(0x77000000), RoundedCornerShape(24.dp))
            .padding(28.dp)
    } else {
        Modifier
            .fillMaxWidth()
            .padding(24.dp)
            .background(Color(0x55000000), RoundedCornerShape(24.dp))
            .padding(28.dp)
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(backgroundBrush),
        contentAlignment = Alignment.Center
    ) {
        if (!state.isPlaying) {
            FestiveFireworksBackground()
        }

        Column(
            modifier = cardModifier,
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                text = if (state.isPlaying) "🚨" else "🎆",
                fontSize = 52.sp,
                textAlign = TextAlign.Center
            )
            Spacer(modifier = Modifier.height(16.dp))
            Text(
                text = state.title,
                fontSize = 28.sp,
                fontWeight = FontWeight.Bold,
                color = accent,
                textAlign = TextAlign.Center
            )
            Spacer(modifier = Modifier.height(16.dp))
            Text(
                text = state.message,
                fontSize = 18.sp,
                color = Color.White,
                textAlign = TextAlign.Center,
                lineHeight = 26.sp
            )
            Spacer(modifier = Modifier.height(24.dp))
            Text(
                text = if (state.isPlaying) {
                    "REMOTE ALERT ACTIVE"
                } else {
                    "May 2027 bring you happiness, peace, and success."
                },
                fontSize = 14.sp,
                color = Color(0xFFCBD5E1),
                textAlign = TextAlign.Center,
                lineHeight = 20.sp
            )
        }
    }
}
