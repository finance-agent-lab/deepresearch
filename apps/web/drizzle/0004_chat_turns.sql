ALTER TABLE messages ADD COLUMN replacement TEXT;
--> statement-breakpoint
CREATE UNIQUE INDEX messages_chat_turn ON messages(chatId,messageId);
