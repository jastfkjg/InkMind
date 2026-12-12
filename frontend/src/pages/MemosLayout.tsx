import { Outlet, useParams } from "react-router-dom";

export default function MemosLayout() {
  const { memoId } = useParams();
  return <Outlet key={memoId} />;
}
