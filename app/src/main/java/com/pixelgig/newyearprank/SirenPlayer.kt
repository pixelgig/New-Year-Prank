package com.pixelgig.newyearprank

import android.content.Context
import android.media.AudioAttributes
import android.media.AudioManager
import android.media.MediaPlayer
import android.media.RingtoneManager

class SirenPlayer(private val context: Context) {
    private var mediaPlayer: MediaPlayer? = null
    private val audioManager = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

    fun startLoopingAtMaxVolume(useAlarmStream: Boolean = true, forceMaxVolume: Boolean = true) {
        if (forceMaxVolume || mediaPlayer?.isPlaying != true) {
            maxStreamVolume(AudioManager.STREAM_MUSIC)
            if (useAlarmStream) {
                maxStreamVolume(AudioManager.STREAM_ALARM)
            }
        }

        if (mediaPlayer?.isPlaying == true) return

        stop()

        val attributes = AudioAttributes.Builder()
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
            .setUsage(if (useAlarmStream) AudioAttributes.USAGE_ALARM else AudioAttributes.USAGE_MEDIA)
            .build()

        val resId = context.resources.getIdentifier("alert_siren", "raw", context.packageName)
        mediaPlayer = try {
            val player = MediaPlayer()
            player.setAudioAttributes(attributes)

            if (resId != 0) {
                val afd = context.resources.openRawResourceFd(resId)
                try {
                    player.setDataSource(afd.fileDescriptor, afd.startOffset, afd.length)
                } finally {
                    afd.close()
                }
            } else {
                val fallbackUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM)
                    ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
                player.setDataSource(context, fallbackUri)
            }

            player.isLooping = true
            player.prepare()
            player.start()
            player
        } catch (_: Exception) {
            null
        }
    }

    private fun maxStreamVolume(streamType: Int) {
        try {
            val maxVol = audioManager.getStreamMaxVolume(streamType)
            audioManager.setStreamVolume(streamType, maxVol, 0)
        } catch (_: Exception) {}
    }

    fun stop() {
        try {
            mediaPlayer?.let {
                if (it.isPlaying) it.stop()
                it.release()
            }
        } catch (_: Exception) {}
        mediaPlayer = null
    }
}
