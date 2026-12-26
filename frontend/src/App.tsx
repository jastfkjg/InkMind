import { Navigate, Route, Routes, useLocation, useParams } from "react-router-dom";
import { useAuth } from "@/context/AuthContext";
import { useI18n } from "@/i18n";
import Studio from "@/pages/Studio";
import Dashboard from "@/pages/Dashboard";
import Login from "@/pages/Login";
import NovelLayout from "@/pages/NovelLayout";
import NovelPeople from "@/pages/NovelPeople";
import NovelPeopleForm from "@/pages/NovelPeopleForm";
import PeopleLayout from "@/pages/PeopleLayout";
import MemosLayout from "@/pages/MemosLayout";
import NovelMemos from "@/pages/NovelMemos";
import NovelMemoForm from "@/pages/NovelMemoForm";
import NovelSettings from "@/pages/NovelSettings";
import NovelWrite from "@/pages/NovelWrite";
import Register from "@/pages/Register";
import UsageDashboard from "@/pages/UsageDashboard";
import AiSettings from "@/pages/AiSettings";
import BackgroundTasks from "@/pages/BackgroundTasks";
import AdminLayout from "@/pages/admin/AdminLayout";
import AdminUsers from "@/pages/admin/AdminUsers";
import AdminUserDetail from "@/pages/admin/AdminUserDetail";
import AdminLogs from "@/pages/admin/AdminLogs";
import AiAssistantFloating from "@/components/AiAssistantFloating";
import Terms from "@/pages/Terms";

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const { t } = useI18n();
  const loc = useLocation();
  if (loading) {
    return (
      <div className="app-shell">
        <p className="muted">{t("app_loading")}</p>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" state={{ from: loc }} replace />;
  }
  return <>{children}</>;
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  const { t } = useI18n();
  const loc = useLocation();
  if (loading) {
    return (
      <div className="app-shell">
        <p className="muted">{t("app_loading")}</p>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" state={{ from: loc }} replace />;
  }
  if (!user.is_admin) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

function NovelPageWrapper({ children }: { children: React.ReactNode }) {
  const { novelId } = useParams<{ novelId: string }>();
  const novelIdNum = novelId ? parseInt(novelId, 10) : undefined;
  
  return (
    <>
      {children}
      <AiAssistantFloating novelId={novelIdNum} />
    </>
  );
}

export default function App() {
  return (
    <>
      <Routes>
        <Route path="/terms" element={<Terms />} />
        <Route path="/login" element={<Login />} />
        <Route path="/register" element={<Register />} />
        <Route
          path="/" element={<Navigate replace to="/chat" />} />
        <Route path="/chat" element={<ProtectedRoute><Studio /></ProtectedRoute>} />
        <Route
          path="/library"
          element={
            <ProtectedRoute>
              <Dashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/usage"
          element={
            <ProtectedRoute>
              <UsageDashboard />
            </ProtectedRoute>
          }
        />
        <Route
          path="/settings"
          element={
            <ProtectedRoute>
              <AiSettings />
            </ProtectedRoute>
          }
        />
        <Route
          path="/tasks"
          element={
            <ProtectedRoute>
              <BackgroundTasks />
            </ProtectedRoute>
          }
        />
        <Route
          path="/novels/:novelId"
          element={
            <ProtectedRoute>
              <NovelPageWrapper>
                <NovelLayout />
              </NovelPageWrapper>
            </ProtectedRoute>
          }
        >
          <Route index element={<Navigate to="write" replace />} />
          <Route path="settings" element={<NovelSettings />} />
          <Route path="write" element={<NovelWrite />} />
          <Route path="people" element={<PeopleLayout />}>
            <Route index element={<NovelPeople />} />
            <Route path="new" element={<NovelPeopleForm />} />
            <Route path=":characterId/edit" element={<NovelPeopleForm />} />
          </Route>
          <Route path="memos" element={<MemosLayout />}>
            <Route index element={<NovelMemos />} />
            <Route path="new" element={<NovelMemoForm />} />
            <Route path=":memoId/edit" element={<NovelMemoForm />} />
          </Route>
        </Route>
        <Route
          path="/admin"
          element={
            <AdminRoute>
              <AdminLayout />
            </AdminRoute>
          }
        >
          <Route index element={<Navigate to="users" replace />} />
          <Route path="users" element={<AdminUsers />} />
          <Route path="users/:userId" element={<AdminUserDetail />} />
          <Route path="logs" element={<AdminLogs />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </>
  );
}
