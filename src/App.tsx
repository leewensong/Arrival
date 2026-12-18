import { RouterProvider, createBrowserRouter } from "react-router-dom";
import { COPY } from "./lib/copy";
import HomePage from "./pages/HomePage";

/** 直接打开 / 或 /space/xxx 时，分包还没加载完：先铺一层与画布同色的底，避免白屏闪烁。 */
function RouteFallback() {
  return (
    <div className="route-fallback" role="status">
      {COPY.route.loading}
    </div>
  );
}

export const router = createBrowserRouter([
  {
    // 启动房间：FXG Splatting-portal（含 three + Spark，单独分包，按需加载）
    path: "/",
    lazy: async () => ({ Component: (await import("./pages/PortalPage")).default }),
    hydrateFallbackElement: <RouteFallback />,
  },
  {
    // arrival.space 房间：点云 + 碰撞体 + 头像 + 传送门（单独分包，按需加载）
    path: "/room/:roomId",
    lazy: async () => ({ Component: (await import("./pages/RoomPage")).default }),
    hydrateFallbackElement: <RouteFallback />,
  },
  { path: "/gallery", Component: HomePage },
  {
    path: "/space/:sceneId",
    // 查看器（含 three + Spark）单独分包，按需加载（R8.4）
    lazy: async () => ({ Component: (await import("./pages/ViewerPage")).default }),
    hydrateFallbackElement: <RouteFallback />,
  },
  { path: "*", Component: HomePage },
]);

export function App() {
  return <RouterProvider router={router} />;
}
