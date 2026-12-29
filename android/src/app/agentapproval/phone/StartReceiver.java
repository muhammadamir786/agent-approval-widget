package app.agentapproval.phone;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** Reconnects after the phone restarts or the app is updated. */
public final class StartReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) { if (State.get(c).computer != null) LinkService.start(c); }
}
