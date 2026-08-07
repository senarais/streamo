// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Script, console} from "forge-std/Script.sol";
import {StreamoDonations} from "../src/StreamoDonations.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";

/// @notice Deploys the donation rail plus two faucet tokens so ERC-20 donations
///         are testable end-to-end on Monad testnet.
///
/// Usage:
///   forge script script/Deploy.s.sol:Deploy \
///     --rpc-url monad_testnet --broadcast --private-key $PRIVATE_KEY
contract Deploy is Script {
    function run() external {
        uint256 pk = vm.envUint("PRIVATE_KEY");
        address deployer = vm.addr(pk);

        // Fee defaults to 0 bps: donors keep 100% of what they send.
        uint16 feeBps = uint16(vm.envOr("FEE_BPS", uint256(0)));
        address feeRecipient = vm.envOr("FEE_RECIPIENT", deployer);

        console.log("Deployer:      ", deployer);
        console.log("Balance (wei): ", deployer.balance);
        console.log("Chain id:      ", block.chainid);

        vm.startBroadcast(pk);

        StreamoDonations rail = new StreamoDonations(deployer, feeBps, feeRecipient);
        MockERC20 musdc = new MockERC20("Streamo Mock USDC", "mUSDC", 6, 1_000e6);
        MockERC20 mbtc = new MockERC20("Streamo Mock BTC", "mBTC", 8, 1e8);

        vm.stopBroadcast();

        console.log("");
        console.log("=== Deployed (chain %s) ===", block.chainid);
        console.log("StreamoDonations: %s", address(rail));
        console.log("mUSDC (6 dec):    %s", address(musdc));
        console.log("mBTC  (8 dec):    %s", address(mbtc));
        console.log("");
        console.log("Copy into web/.env.local:");
        console.log("NEXT_PUBLIC_DONATIONS_ADDRESS=%s", address(rail));
        console.log("NEXT_PUBLIC_TOKEN_MUSDC=%s", address(musdc));
        console.log("NEXT_PUBLIC_TOKEN_MBTC=%s", address(mbtc));
        // Lets the watcher replay the full donation history on a cold start
        // instead of only seeing donations made while the server was running.
        console.log("NEXT_PUBLIC_START_BLOCK=%s", block.number);
    }
}
