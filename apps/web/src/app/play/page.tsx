"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import api from "../../lib/api";
import { useAuthStore } from "../../stores/auth";
import { connectSocket, disconnectSocket } from "../../lib/socket";
import { useOnlineStatus } from "../../lib/useOnlineStatus";
import { useInstallPrompt } from "../../lib/useInstallPrompt";
import ActivityFeed from "../../components/ActivityFeed";
import ChallengePopup from "../../components/ChallengePopup";
import ErrorBoundary from "../../components/ErrorBoundary";
import WinLossDrawPieCard from "../../components/stats/WinLossDrawPieCard";

export default function PlayPage() {
  const router = useRouter();
  const { user, isLoading, fetchMe, logout } = useAuthStore();
  const isOnline = useOnlineStatus();
  const { canInstall, install } = useInstallPrompt();
  const [record, setRecord] = useState<{ wins: number; losses: number; draws: number } | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  useEffect(() => {
    if (!user) fetchMe();
  }, [user, fetchMe]);

  useEffect(() => {
    if (!isLoading && !user) {
      router.push("/login");
    }
  }, [isLoading, user, router]);

  // Connect socket when authenticated
  useEffect(() => {
    if (user) {
      connectSocket();
      return () => disconnectSocket();
    }
  }, [user]);

  useEffect(() => {
    if (!user || !isOnline) return;
    let active = true;
    setStatsLoading(true);
    api
      .get("/api/v1/stats")
      .then(({ data }) => {
        if (active && data?.record) {
          setRecord({
            wins: data.record.wins ?? 0,
            losses: data.record.losses ?? 0,
            draws: data.record.draws ?? 0,
          });
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setStatsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user, isOnline]);

  if (isLoading) {
    return (
      <main className="flex items-center justify-center min-h-screen">
        <p className="text-gray-400">Loading...</p>
      </main>
    );
  }

  if (!user) return null;

  return (
    <main className="flex flex-col items-center justify-center min-h-screen p-4">
      <div className="bg-gray-900 rounded-lg p-8 max-w-md w-full text-center">
        <Image src="/logo.png" alt="EyeOnChess" width={64} height={64} className="mx-auto mb-3" />
        <h1 className="text-3xl font-bold mb-4">Play</h1>
        <p className="text-gray-300 mb-2">
          Welcome, <span className="font-semibold">{user.username}</span>
        </p>
        <p className="text-gray-400 text-sm mb-6">
          Rating: {user.rating} &middot; {user.email}
        </p>
        <div className="flex flex-col gap-3 mb-6">
          <Link
            href="/play/bot"
            className="px-4 py-2 bg-green-600 hover:bg-green-700 rounded font-medium transition-colors"
          >
            Play vs Bot
            {!isOnline && <span className="text-xs text-green-300 ml-1">(offline)</span>}
          </Link>
          {isOnline ? (
            <Link
              href="/play/friend"
              className="px-4 py-2 bg-blue-600 hover:bg-blue-700 rounded font-medium transition-colors"
            >
              Challenge a Friend
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              Challenge a Friend
            </span>
          )}
          {isOnline ? (
            <Link
              href="/wallet"
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
            >
              Wallet & External Custody
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              Wallet & External Custody
            </span>
          )}
          {isOnline ? (
            <Link
              href="/exchange"
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
            >
              Market Exchange
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              Market Exchange
            </span>
          )}
          {isOnline ? (
            <Link
              href="/history"
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
            >
              Game History
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              Game History
            </span>
          )}
          {isOnline ? (
            <Link
              href="/stats"
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
            >
              Stats
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              Stats
            </span>
          )}
          {isOnline ? (
            <Link
              href="/collections"
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
            >
              Collections
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              Collections
            </span>
          )}
          {isOnline ? (
            <Link
              href={`/profile/${user.username}`}
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
            >
              My Profile
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              My Profile
            </span>
          )}
          {isOnline ? (
            <Link
              href="/invites"
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
            >
              Invites
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              Invites
            </span>
          )}
          {isOnline ? (
            <Link
              href="/friends"
              className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
            >
              Friends
            </Link>
          ) : (
            <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
              Friends
            </span>
          )}
          <Link
            href="/settings"
            className="px-4 py-2 bg-gray-700 hover:bg-gray-600 rounded font-medium transition-colors"
          >
            Settings
          </Link>
          {user.role === "ADMIN" &&
            (isOnline ? (
              <>
                <Link
                  href="/escrow"
                  className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 rounded font-medium transition-colors"
                >
                  Escrow Management
                </Link>
                <a
                  href={process.env.NEXT_PUBLIC_ADMIN_URL || "#"}
                  className="px-4 py-2 bg-purple-600 hover:bg-purple-700 rounded font-medium transition-colors"
                >
                  Admin Panel
                </a>
              </>
            ) : (
              <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed">
                Admin Panel
              </span>
            ))}
        </div>
        {isOnline ? (
          <button
            onClick={async () => {
              await logout();
              router.push("/login");
            }}
            className="px-4 py-2 bg-red-600 hover:bg-red-700 rounded font-medium transition-colors"
          >
            Log Out
          </button>
        ) : (
          <span className="px-4 py-2 bg-gray-800 rounded font-medium text-gray-500 cursor-not-allowed inline-block">
            Log Out
          </span>
        )}

        {/* Win / Loss / Draw Summary */}
        {isOnline && (statsLoading || record !== null) && (
          <div className="mt-6">
            <WinLossDrawPieCard
              title="Game Record"
              wins={record?.wins ?? 0}
              losses={record?.losses ?? 0}
              draws={record?.draws ?? 0}
              loading={statsLoading}
            />
          </div>
        )}

        {/* Activity feed */}
        {isOnline && (
          <ErrorBoundary>
            <ActivityFeed />
          </ErrorBoundary>
        )}

        {/* Online indicator */}
        <div className="flex items-center justify-center gap-2 mt-4">
          <span className={`w-2 h-2 rounded-full ${isOnline ? "bg-green-400" : "bg-red-400"}`} />
          <span className="text-xs text-gray-500">{isOnline ? "Online" : "Offline"}</span>
        </div>

        {/* Install PWA */}
        {canInstall && (
          <button
            onClick={install}
            className="mt-3 w-full py-2 bg-purple-600 hover:bg-purple-700 rounded font-medium text-sm transition-colors"
          >
            Install App
          </button>
        )}
      </div>
      <ChallengePopup />
    </main>
  );
}
