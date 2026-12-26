import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";

const RETURN_PAGE_KEY = "inkmind_navigation_return";
type ReturnPage = { userId: number; path: string };

function isWorkspacePage(pathname: string): boolean {
  return pathname === "/library" || pathname === "/chat" || /^\/novels\/\d+(?:\/|$)/.test(pathname);
}

function readReturnPage(userId: number): ReturnPage | null {
  try {
    const stored = JSON.parse(sessionStorage.getItem(RETURN_PAGE_KEY) ?? "null") as ReturnPage | null;
    return stored?.userId === userId && typeof stored.path === "string" && isWorkspacePage(stored.path.split(/[?#]/)[0])
      ? stored : null;
  } catch {
    return null;
  }
}

type NavigationState = {
  lastValidPage: string | null;
  chatPage: string;
  currentPath: string;
  goBackSmart: () => void;
  registerLeaveGuard: (guard: () => Promise<boolean>) => () => void;
  beforeLeave: () => Promise<boolean>;
};

const NavigationContext = createContext<NavigationState | null>(null);

export function NavigationProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const nav = useNavigate();
  const { user } = useAuth();
  const userId = user?.id;
  const leaveGuard = useRef<(() => Promise<boolean>) | null>(null);
  const registerLeaveGuard = useCallback((guard: () => Promise<boolean>) => {
    leaveGuard.current = guard;
    return () => { if (leaveGuard.current === guard) leaveGuard.current = null; };
  }, []);
  const beforeLeave = useCallback(async () => leaveGuard.current ? leaveGuard.current() : true, []);
  const [returnPage, setReturnPage] = useState<ReturnPage | null>(null);
  const [lastChat, setLastChat] = useState<ReturnPage | null>(null);
  const lastValidPage = returnPage && returnPage.userId === userId ? returnPage.path : null;
  const chatPage = lastChat && lastChat.userId === userId ? lastChat.path :
    lastValidPage?.startsWith("/chat?") ? lastValidPage : "/chat";
  const [currentPath, setCurrentPath] = useState(location.pathname);

  useEffect(() => {
    const { pathname, search, hash } = location;
    setCurrentPath(pathname);

    if (userId === undefined) {
      setReturnPage(null);
      setLastChat(null);
      return;
    }
    if (isWorkspacePage(pathname)) {
      const next = { userId, path: `${pathname}${search}${hash}` };
      setReturnPage(next);
      if (pathname === "/chat") setLastChat(next);
      if (/^\/novels\/\d+\/write\/?$/.test(pathname)) {
        const thread = new URLSearchParams(search).get("thread");
        if (thread && /^\d+$/.test(thread)) setLastChat({userId, path: "/chat?thread=" + thread});
      }
      try {
        sessionStorage.setItem(RETURN_PAGE_KEY, JSON.stringify(next));
      } catch {
        // Navigation still works in memory when browser storage is unavailable.
      }
    } else {
      setReturnPage(previous => previous?.userId === userId ? previous : readReturnPage(userId));
    }
  }, [location, userId]);

  const goBackSmart = useCallback(() => {
    if (lastValidPage) {
      nav(lastValidPage);
    } else {
      nav("/");
    }
  }, [lastValidPage, nav]);

  const value = useMemo(
    () => ({
      lastValidPage,
      chatPage,
      currentPath,
      goBackSmart,
      registerLeaveGuard,
      beforeLeave,
    }),
    [lastValidPage, chatPage, currentPath, goBackSmart, registerLeaveGuard, beforeLeave]
  );

  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>;
}

export function useNavigation() {
  const ctx = useContext(NavigationContext);
  if (!ctx) {
    throw new Error("useNavigation must be used within a NavigationProvider");
  }
  return ctx;
}
