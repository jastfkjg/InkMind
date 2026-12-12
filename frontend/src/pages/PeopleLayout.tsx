import { Outlet, useParams } from "react-router-dom";

/** 人物子路由容器（列表 / 新建 / 编辑） */
export default function PeopleLayout() {
  const { characterId } = useParams();
  return <Outlet key={characterId} />;
}
