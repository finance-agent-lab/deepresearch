'use client';

import { createContext, useContext } from 'react';

export interface Chat {
  id: string;
  title: string;
  createdAt: string;
  sources: string[];
  files: { fileId: string; name: string }[];
}

type ChatList = {
  chats: Chat[];
  setChats: (chats: Chat[]) => void;
  loading: boolean;
  failed: boolean;
};

export const ChatListContext = createContext<ChatList | null>(null);

export function useChatList() {
  const value = useContext(ChatListContext);
  if (!value) throw new Error('Missing chat list');
  return value;
}
