"""Explicit local ANDREA10 consent, never invoked by install or ordinary launch."""
import json
from bridge import BridgeService
from outbound_client import config_path, load_config, _load_mt5


def main():
    path = config_path()
    loaded = load_config(path)
    service = BridgeService(loaded["service_config"], _load_mt5())
    from andrea10_demo import require_demo
    service._with_terminal(lambda account: require_demo(service, account))
    print("ANDREA10: consenso locale SOLO per il conto Axi DEMO gia associato.")
    print("Non abilita LIVE, non avvia il bot e non usa il consenso di BERTO.")
    print("Procedere soltanto dopo la validazione e l'autorizzazione nella piattaforma.")
    if input("Per autorizzare scrivi AUTORIZZO ANDREA10 DEMO: ").strip() != "AUTORIZZO ANDREA10 DEMO":
        print("Nessuna autorizzazione creata.")
        return
    target = path.with_name("andrea10-consent.json")
    temporary = target.with_suffix(".tmp")
    temporary.write_text(json.dumps({"botId": "ANDREA10", "accountId": str(service.config["account_id"]), "demo": True}), encoding="utf-8")
    temporary.replace(target)
    print("Consenso locale ANDREA10 registrato. Il bot non e stato avviato.")


if __name__ == "__main__":
    main()
