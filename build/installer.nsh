; Disconnect from Kiro on uninstall. After an update the app connects again by itself.
!macro customUnInstall
  Delete "$PROFILE\.kiro\hooks\agent-approval-widget.json"
!macroend
