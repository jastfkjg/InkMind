import AppHeader from "@/components/AppHeader";
import Conversation from "@/components/studio/Conversation";
import { useAuth } from "@/context/AuthContext";

export default function Studio() {
  const { user } = useAuth();
  return <div className="studio-page paper-ui collection-page">
    <AppHeader showNavigation />
    <main><Conversation key={user?.id} /></main>
  </div>;
}
