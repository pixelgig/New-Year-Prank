package com.pixelgig.newyearprank

import android.Manifest
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.*
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class MainActivity : ComponentActivity() {
    private val statusEndpoint = "https://new-year-prank.gstdesk-nividhi.workers.dev/status"
    private lateinit var sirenPlayer: SirenPlayer
    private val scope = CoroutineScope(Dispatchers.IO + SupervisorJob())

    private val requestNotifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { /* optional */ }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        sirenPlayer = SirenPlayer(this)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            requestNotifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }

        setContent {
            var isPlaying by remember { mutableStateOf(false) }
            var title by remember { mutableStateOf("🎆 New Year 2027 Surprise") }
            var message by remember { mutableStateOf("Connecting to your surprise...") }

            LaunchedEffect(Unit) {
                while (isActive) {
                    try {
                        val json = withContext(Dispatchers.IO) {
                            val conn = (URL(statusEndpoint).openConnection() as HttpURLConnection).apply {
                                connectTimeout = 4000
                                readTimeout = 4000
                                requestMethod = "GET"
                            }
                            val text = conn.inputStream.bufferedReader().use { it.readText() }
                            conn.disconnect()
                            JSONObject(text)
                        }
                        val action = json.optString("action", "STOP")
                        val remoteTitle = json.optString("title", "⚠️ SYSTEM ALERT")
                        val remoteMessage = json.optString("message", "Happy New Year 2027! Never install random APKs!")

                        title = remoteTitle
                        message = remoteMessage

                        if (action == "START") {
                            isPlaying = true
                            sirenPlayer.startLoopingAtMaxVolume()
                        } else {
                            isPlaying = false
                            sirenPlayer.stop()
                        }
                    } catch (_: Exception) {
                        // Keep current state if offline
                    }
                    delay(2500L)
                }
            }

            PrankScreen(
                isPlaying = isPlaying,
                title = title,
                message = message,
                onDismissLocal = {
                    isPlaying = false
                    sirenPlayer.stop()
                }
            )
        }
    }

    override fun onDestroy() {
        super.onDestroy()
        scope.cancel()
        sirenPlayer.stop()
    }
}

@Composable
private fun PrankScreen(
    isPlaying: Boolean,
    title: String,
    message: String,
    onDismissLocal: () -> Unit
) {
    val bgColor = if (isPlaying) Color(0xFF2B0709) else Color(0xFF0B0F19)
    val accent = if (isPlaying) Color(0xFFFF4D4F) else Color(0xFF38BDF8)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(bgColor)
            .padding(24.dp),
        contentAlignment = Alignment.Center
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .background(Color(0x33000000), RoundedCornerShape(20.dp))
                .padding(24.dp),
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            Text(
                text = title,
                fontSize = 26.sp,
                fontWeight = FontWeight.Bold,
                color = accent,
                textAlign = TextAlign.Center
            )
            Spacer(modifier = Modifier.height(16.dp))
            Text(
                text = message,
                fontSize = 18.sp,
                color = Color.White,
                textAlign = TextAlign.Center,
                lineHeight = 26.sp
            )
            Spacer(modifier = Modifier.height(28.dp))
            Text(
                text = if (isPlaying) "🚨 REMOTE SIREN ACTIVE" else "Happy New Year 2027! Stay safe online.",
                fontSize = 13.sp,
                color = Color(0xFFCBD5E1),
                textAlign = TextAlign.Center
            )
            if (isPlaying) {
                Spacer(modifier = Modifier.height(16.dp))
                OutlinedButton(
                    onClick = onDismissLocal,
                    shape = RoundedCornerShape(12.dp)
                ) {
                    Text("Silence locally", color = Color.White)
                }
            }
        }
    }
}
