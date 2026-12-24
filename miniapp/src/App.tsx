import { useCallback, useEffect, useState } from "react";
import { Card, Page } from "./components/ui";
import { apiGet, type Me } from "./lib/api";
import { initialRoute, isInsideTelegram, WebApp, type InitialRoute } from "./lib/telegram";
import AdminPage from "./pages/AdminPage";
import BankSetupPage from "./pages/BankSetupPage";
import CheckoutPage from "./pages/CheckoutPage";
import HomePage from "./pages/HomePage";
import SellMediaPage from "./pages/SellMediaPage";
import WithdrawPage from "./pages/WithdrawPage";

export type Route = InitialRoute;
export type Navigate = (to: Route) => void;

export default function App() {
  const [route, setRoute] = useState<Route>(() => initialRoute());
  // Group from `startapp=sell_<id>` stays the default target even after visiting other screens.
  const [launchGroup] = useState<string | undefined>(() => {
    const r = initialRoute();
    return r.name === "sell" ? r.groupChatId : undefined;
  });

  const [banned, setBanned] = useState<string | null>(null);
  useEffect(() => {
    if (!isInsideTelegram()) return;
    apiGet<Me>("/me")
      .then((m) => {
        if (m.user.banned) setBanned(m.user.banReason ?? "");
      })
      .catch(() => undefined);
  }, []);

  const navigate = useCallback<Navigate>((to) => {
    setRoute(to);
    window.scrollTo({ top: 0 });
  }, []);

  // Telegram's native back button on every screen except Home.
  useEffect(() => {
    if (route.name === "home") {
      WebApp.BackButton.hide();
      return;
    }
    const back = () => navigate({ name: "home" });
    WebApp.BackButton.show();
    WebApp.BackButton.onClick(back);
    return () => {
      WebApp.BackButton.offClick(back);
    };
  }, [route, navigate]);

  if (!isInsideTelegram()) {
    return (
      <Page title="Media Market">
        <Card>
          <p className="text-[15px]">This app runs inside Telegram. Open it from the bot's menu button or a group's “📸 Sell Photo / Video” button.</p>
        </Card>
      </Page>
    );
  }

  if (banned !== null) {
    return (
      <Page title="Account banned">
        <Card className="text-center">
          <p className="text-4xl">⛔</p>
          <p className="mt-2 font-semibold">Your account has been banned from this service.</p>
          {banned && <p className="mt-1 text-sm text-hint">Reason: {banned}</p>}
        </Card>
      </Page>
    );
  }

  switch (route.name) {
    case "admin":
      return <AdminPage />;
    case "bank":
      return <BankSetupPage navigate={navigate} returnTo={route.returnTo} />;
    case "withdraw":
      return <WithdrawPage navigate={navigate} />;
    case "sell":
      return <SellMediaPage navigate={navigate} groupChatId={route.groupChatId ?? launchGroup} />;
    case "checkout":
      return <CheckoutPage navigate={navigate} shortCode={route.shortCode} openReport={route.report} />;
    default:
      return <HomePage navigate={navigate} launchGroup={launchGroup} />;
  }
}
