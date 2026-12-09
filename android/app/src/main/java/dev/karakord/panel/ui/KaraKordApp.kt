package dev.karakord.panel.ui

import androidx.compose.runtime.Composable
import androidx.compose.ui.platform.LocalContext
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import dev.karakord.panel.storage.Profile
import dev.karakord.panel.service.TunnelService

@Composable
fun KaraKordApp(requireAuthThen: (() -> Unit) -> Unit) {
    val navController = rememberNavController()
    val context = LocalContext.current

    fun connect(profile: Profile) {
        requireAuthThen {
            TunnelService.start(context, profile.id)
            navController.navigate("connect/${profile.id}") { launchSingleTop = true }
        }
    }

    NavHost(navController = navController, startDestination = "profiles") {
        composable("profiles") {
            ProfilesScreen(
                onAddProfile = { navController.navigate("edit/${ProfileEditViewModel.NEW_PROFILE}") },
                onEditProfile = { id -> navController.navigate("edit/$id") },
                onConnectProfile = ::connect,
                onOpenSettings = { navController.navigate("settings") },
            )
        }
        composable("edit/{profileId}") { entry ->
            val profileId = entry.arguments?.getString("profileId").orEmpty()
            ProfileEditScreen(
                profileId = profileId,
                onDone = { navController.popBackStack() },
            )
        }
        composable("connect/{profileId}") { entry ->
            val profileId = entry.arguments?.getString("profileId").orEmpty()
            ConnectionScreen(
                profileId = profileId,
                onOpenPanel = {
                    navController.navigate("panel/$profileId") { launchSingleTop = true }
                },
                onEditProfile = { navController.navigate("edit/$profileId") },
                onBack = { navController.popBackStack() },
                requireAuthThen = requireAuthThen,
            )
        }
        composable("panel/{profileId}") { entry ->
            val profileId = entry.arguments?.getString("profileId").orEmpty()
            PanelScreen(
                profileId = profileId,
                onBack = { navController.popBackStack() },
                onDisconnectToProfiles = {
                    navController.popBackStack("profiles", inclusive = false)
                },
            )
        }
        composable("settings") {
            SettingsScreen(
                onBack = { navController.popBackStack() },
                onDataCleared = {
                    navController.popBackStack("profiles", inclusive = false)
                },
            )
        }
    }
}
