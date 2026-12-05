// Shared with the Deno workers; previews may show invalid-length bubbles without crashing.
export { WHATSAPP_MESSAGE_BREAK_DELIMITER, previewOutgoingBubbles as splitWhatsAppMessageSegments, splitIntoBubbles } from '../../supabase/functions/_shared/outgoing-bubbles';
