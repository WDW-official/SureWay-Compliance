import 'server-only';

export function whatsappChannels() {
  const messaging = process.env.WHATSAPP_PHONE_NUMBER_ID?.trim();
  const voice = process.env.WHATSAPP_VOICE_PHONE_NUMBER_ID?.trim();
  const conflict = !!voice && voice === messaging;
  const messagingId = messaging && /^\d+$/.test(messaging) && !conflict ? messaging : undefined;
  return {
    messagingId,
    // Only expose readiness to staff. Voice provisioning remains external and disabled.
    status: {
      conflict,
      messagingConfigured: !!messagingId && !!process.env.WHATSAPP_TOKEN && !!process.env.WHATSAPP_TEMPLATE_NAME,
      webhookConfigured: !!messagingId && !!process.env.WHATSAPP_APP_SECRET && !!process.env.WHATSAPP_VERIFY_TOKEN,
      voicePrepared: !!messagingId && !!voice && /^\d+$/.test(voice) && !!process.env.ELEVENLABS_AGENT_ID?.trim()
    }
  };
}
