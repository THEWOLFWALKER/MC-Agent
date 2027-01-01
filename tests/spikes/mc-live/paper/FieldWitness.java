package lab;

import java.util.Locale;
import org.bukkit.Location;
import org.bukkit.entity.Item;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.java.JavaPlugin;

/** Passive, synchronous lab events only. No commands, task, file or network I/O. */
public final class FieldWitness extends JavaPlugin implements Listener {
    @Override public void onEnable() {
        getServer().getPluginManager().registerEvents(this, this);
        getLogger().info("monitor enabled for FecProbe26");
    }
    private void record(Player p, String kind, Location loc, String detail) {
        if (!p.getName().equals("FecProbe26")) return;
        getLogger().info(String.format(Locale.ROOT,
            "event=%s entity=%d tick=%d world=%s location=%.6f,%.6f,%.6f %s",
            kind, p.getEntityId(), p.getWorld().getGameTime(), p.getWorld().getName(),
            loc.getX(), loc.getY(), loc.getZ(), detail));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void join(PlayerJoinEvent e) {record(e.getPlayer(),"join",e.getPlayer().getLocation(),"-");}
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void move(PlayerMoveEvent e) {
        Location a=e.getFrom(),b=e.getTo();
        if (b!=null && (a.getBlockX()!=b.getBlockX() || a.getBlockY()!=b.getBlockY() || a.getBlockZ()!=b.getBlockZ()))
            record(e.getPlayer(),"cross",b,"-");
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void block(BlockBreakEvent e) {
        record(e.getPlayer(),"break",e.getBlock().getLocation(),String.valueOf((Object)e.getBlock().getType()));
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void collect(EntityPickupItemEvent e) {
        if (!(e.getEntity() instanceof Player p)) return;
        Item drop=e.getItem();
        record(p,"pickup",drop.getLocation(),"drop="+drop.getEntityId()+" type="+String.valueOf((Object)drop.getItemStack().getType())+" remaining="+e.getRemaining());
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void quit(PlayerQuitEvent e) {record(e.getPlayer(),"quit",e.getPlayer().getLocation(),"-");}
}
