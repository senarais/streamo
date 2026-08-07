// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {Test, console} from "forge-std/Test.sol";
import {StreamoDonations} from "../src/StreamoDonations.sol";
import {MockERC20} from "../src/mocks/MockERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20Errors} from "@openzeppelin/contracts/interfaces/draft-IERC6093.sol";

/// @dev Streamer whose fallback reverts, to prove donations fail loudly instead of
///      silently burning funds.
contract RejectingStreamer {
    receive() external payable {
        revert("nope");
    }
}

/// @dev Attempts to re-enter donate() from the payout callback.
contract ReentrantStreamer {
    StreamoDonations private immutable rail;
    bool private entered;

    constructor(StreamoDonations rail_) {
        rail = rail_;
    }

    receive() external payable {
        if (entered) return;
        entered = true;
        rail.donate{value: 0.01 ether}(address(this), "loop", "loop");
    }
}

contract StreamoDonationsTest is Test {
    StreamoDonations internal rail;
    MockERC20 internal usdc;

    address internal owner = makeAddr("owner");
    address internal feeSink = makeAddr("feeSink");
    address internal streamer = makeAddr("streamer");
    address internal donor = makeAddr("donor");

    function setUp() public {
        rail = new StreamoDonations(owner, 0, feeSink);
        usdc = new MockERC20("Mock USD Coin", "mUSDC", 6, 1_000e6);

        vm.prank(streamer);
        rail.register("sena");

        vm.deal(donor, 100 ether);
        usdc.mint(donor, 10_000e6);
    }

    // ------------------------------------------------------------------
    // Registry
    // ------------------------------------------------------------------

    function test_register_storesNormalizedHandleBothWays() public view {
        assertEq(rail.handleOf(streamer), "sena");
        assertEq(rail.handleOwner(keccak256("sena")), streamer);
        assertTrue(rail.isRegistered(streamer));
    }

    function test_register_normalizesUppercase() public {
        address s2 = makeAddr("s2");
        vm.prank(s2);
        rail.register("BiGnAmE");

        assertEq(rail.handleOf(s2), "bigname");
        assertEq(rail.resolve("BIGNAME"), s2);
        assertEq(rail.resolve("bigname"), s2);
    }

    function test_register_revertsOnTakenHandleRegardlessOfCase() public {
        address s2 = makeAddr("s2");
        vm.prank(s2);
        vm.expectRevert(StreamoDonations.HandleTaken.selector);
        rail.register("SENA");
    }

    function test_register_revertsWhenAlreadyRegistered() public {
        vm.prank(streamer);
        vm.expectRevert(StreamoDonations.AlreadyRegistered.selector);
        rail.register("another");
    }

    function test_register_rejectsBadHandles() public {
        address s2 = makeAddr("s2");

        vm.prank(s2);
        vm.expectRevert(StreamoDonations.HandleTooShort.selector);
        rail.register("ab");

        vm.prank(s2);
        vm.expectRevert(StreamoDonations.HandleTooLong.selector);
        rail.register("aaaaaaaaaaaaaaaaaaaaaaaaa"); // 25 bytes

        vm.prank(s2);
        vm.expectRevert(abi.encodeWithSelector(StreamoDonations.HandleInvalidCharacter.selector, 4));
        rail.register("sena-x");

        vm.prank(s2);
        vm.expectRevert(abi.encodeWithSelector(StreamoDonations.HandleInvalidCharacter.selector, 0));
        rail.register(unicode"🔥fire");
    }

    function test_isHandleAvailable() public view {
        assertFalse(rail.isHandleAvailable("sena"));
        assertFalse(rail.isHandleAvailable("SENA"));
        assertFalse(rail.isHandleAvailable("ab"));
        assertFalse(rail.isHandleAvailable("bad-handle"));
        assertTrue(rail.isHandleAvailable("free_handle_1"));
    }

    function test_transferHandle_movesOwnershipAndRoutesFutureDonations() public {
        address cold = makeAddr("cold");

        vm.prank(streamer);
        rail.transferHandle(cold);

        assertEq(rail.handleOf(cold), "sena");
        assertEq(rail.handleOf(streamer), "");
        assertEq(rail.resolve("sena"), cold);
        assertFalse(rail.isRegistered(streamer));

        vm.prank(donor);
        rail.donate{value: 1 ether}(cold, "a", "b");
        assertEq(cold.balance, 1 ether);

        // The old address is no longer a valid donation target.
        vm.prank(donor);
        vm.expectRevert(abi.encodeWithSelector(StreamoDonations.NotRegistered.selector, streamer));
        rail.donate{value: 1 ether}(streamer, "a", "b");
    }

    // ------------------------------------------------------------------
    // Native donations
    // ------------------------------------------------------------------

    function test_donate_forwardsFullAmountWhenFeeIsZero() public {
        vm.prank(donor);
        uint256 id = rail.donate{value: 2.5 ether}(streamer, "Budi", "gg wp");

        assertEq(id, 1);
        assertEq(streamer.balance, 2.5 ether);
        assertEq(feeSink.balance, 0);
        assertEq(address(rail).balance, 0, "rail must never custody funds");
        assertEq(rail.donationCount(), 1);
    }

    function test_donate_emitsEventWithHandleNameAndMessage() public {
        vm.expectEmit(true, true, true, true, address(rail));
        emit StreamoDonations.Donation(
            1, streamer, donor, address(0), 1 ether, 1 ether, 0, block.timestamp, "sena", "Budi", "semangat bang!"
        );

        vm.prank(donor);
        rail.donate{value: 1 ether}(streamer, "Budi", "semangat bang!");
    }

    function test_donate_appliesFee() public {
        vm.prank(owner);
        rail.setFee(250, feeSink); // 2.5%

        vm.prank(donor);
        rail.donate{value: 10 ether}(streamer, "Budi", "");

        assertEq(feeSink.balance, 0.25 ether);
        assertEq(streamer.balance, 9.75 ether);
        assertEq(address(rail).balance, 0);
    }

    function test_donate_revertsOnZeroValue() public {
        vm.prank(donor);
        vm.expectRevert(StreamoDonations.ZeroAmount.selector);
        rail.donate{value: 0}(streamer, "Budi", "");
    }

    function test_donate_revertsForUnregisteredStreamer() public {
        address ghost = makeAddr("ghost");
        vm.prank(donor);
        vm.expectRevert(abi.encodeWithSelector(StreamoDonations.NotRegistered.selector, ghost));
        rail.donate{value: 1 ether}(ghost, "Budi", "");
    }

    function test_donate_revertsOnOversizedText() public {
        string memory longName = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; // 33 bytes
        vm.prank(donor);
        vm.expectRevert(StreamoDonations.NameTooLong.selector);
        rail.donate{value: 1 ether}(streamer, longName, "");

        bytes memory longMsg = new bytes(281);
        for (uint256 i = 0; i < 281; ++i) {
            longMsg[i] = "a";
        }
        vm.prank(donor);
        vm.expectRevert(StreamoDonations.MessageTooLong.selector);
        rail.donate{value: 1 ether}(streamer, "ok", string(longMsg));
    }

    function test_donate_maxLengthTextIsAccepted() public {
        bytes memory maxName = new bytes(32);
        bytes memory maxMsg = new bytes(280);
        for (uint256 i = 0; i < 32; ++i) {
            maxName[i] = "n";
        }
        for (uint256 i = 0; i < 280; ++i) {
            maxMsg[i] = "m";
        }

        vm.prank(donor);
        rail.donate{value: 1 ether}(streamer, string(maxName), string(maxMsg));
        assertEq(rail.donationCount(), 1);
    }

    function test_donate_revertsWhenStreamerRejectsPayout() public {
        RejectingStreamer bad = new RejectingStreamer();
        vm.prank(address(bad));
        rail.register("badguy");

        vm.prank(donor);
        vm.expectRevert(abi.encodeWithSelector(StreamoDonations.NativeTransferFailed.selector, address(bad)));
        rail.donate{value: 1 ether}(address(bad), "Budi", "");
    }

    function test_donate_reentrancyIsBlocked() public {
        ReentrantStreamer attacker = new ReentrantStreamer(rail);
        vm.prank(address(attacker));
        rail.register("attacker");

        // The re-entrant inner call reverts on the guard, which bubbles up through
        // the payout `call` as a failed native transfer.
        vm.prank(donor);
        vm.expectRevert(abi.encodeWithSelector(StreamoDonations.NativeTransferFailed.selector, address(attacker)));
        rail.donate{value: 1 ether}(address(attacker), "Budi", "");

        assertEq(rail.donationCount(), 0);
    }

    function test_receive_rejectsBareTransfers() public {
        vm.prank(donor);
        (bool ok,) = address(rail).call{value: 1 ether}("");
        assertFalse(ok);
        assertEq(address(rail).balance, 0);
    }

    // ------------------------------------------------------------------
    // ERC-20 donations
    // ------------------------------------------------------------------

    function test_donateERC20_pullsFromDonorStraightToStreamer() public {
        vm.startPrank(donor);
        usdc.approve(address(rail), 500e6);
        uint256 id = rail.donateERC20(streamer, address(usdc), 500e6, "Budi", "buy coffee");
        vm.stopPrank();

        assertEq(id, 1);
        assertEq(usdc.balanceOf(streamer), 500e6);
        assertEq(usdc.balanceOf(address(rail)), 0, "rail must never custody tokens");
    }

    function test_donateERC20_appliesFee() public {
        vm.prank(owner);
        rail.setFee(1_000, feeSink); // 10%, the cap

        vm.startPrank(donor);
        usdc.approve(address(rail), 100e6);
        rail.donateERC20(streamer, address(usdc), 100e6, "Budi", "");
        vm.stopPrank();

        assertEq(usdc.balanceOf(streamer), 90e6);
        assertEq(usdc.balanceOf(feeSink), 10e6);
    }

    function test_donateERC20_emitsCorrectTokenAddress() public {
        vm.prank(donor);
        usdc.approve(address(rail), 25e6);

        vm.expectEmit(true, true, true, true, address(rail));
        emit StreamoDonations.Donation(
            1, streamer, donor, address(usdc), 25e6, 25e6, 0, block.timestamp, "sena", "Budi", "nice stream"
        );

        vm.prank(donor);
        rail.donateERC20(streamer, address(usdc), 25e6, "Budi", "nice stream");
    }

    function test_donateERC20_revertsWithoutApproval() public {
        vm.prank(donor);
        vm.expectRevert(
            abi.encodeWithSelector(IERC20Errors.ERC20InsufficientAllowance.selector, address(rail), 0, 100e6)
        );
        rail.donateERC20(streamer, address(usdc), 100e6, "Budi", "");
    }

    function test_donateERC20_revertsOnZeroToken() public {
        vm.prank(donor);
        vm.expectRevert(StreamoDonations.ZeroAddress.selector);
        rail.donateERC20(streamer, address(0), 100e6, "Budi", "");
    }

    // ------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------

    function test_setFee_revertsAboveCap() public {
        vm.prank(owner);
        vm.expectRevert(StreamoDonations.FeeTooHigh.selector);
        rail.setFee(1_001, feeSink);
    }

    function test_setFee_revertsOnZeroRecipientWithNonZeroFee() public {
        vm.prank(owner);
        vm.expectRevert(StreamoDonations.ZeroAddress.selector);
        rail.setFee(100, address(0));
    }

    function test_setFee_onlyOwner() public {
        vm.prank(donor);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, donor));
        rail.setFee(100, feeSink);
    }

    function test_rescueERC20() public {
        usdc.mint(address(rail), 42e6);
        vm.prank(owner);
        rail.rescueERC20(address(usdc), owner, 42e6);
        assertEq(usdc.balanceOf(owner), 42e6);
    }

    function test_rescueNative() public {
        vm.deal(address(rail), 3 ether);
        vm.prank(owner);
        rail.rescueNative(owner, 3 ether);
        assertEq(owner.balance, 3 ether);
    }

    // ------------------------------------------------------------------
    // Gas: the frontend hardcodes limits, so these numbers must stay honest.
    // ------------------------------------------------------------------

    function test_gas_report() public {
        vm.startPrank(donor);
        uint256 g0 = gasleft();
        rail.donate{value: 1 ether}(streamer, "Budi", "gg wp bang semangat terus streamnya");
        console.log("donate (native, 35-char msg) gas:", g0 - gasleft());

        usdc.approve(address(rail), type(uint256).max);
        uint256 g1 = gasleft();
        rail.donateERC20(streamer, address(usdc), 10e6, "Budi", "gg wp bang semangat terus streamnya");
        console.log("donateERC20 (warm approval) gas:", g1 - gasleft());
        vm.stopPrank();

        address s3 = makeAddr("s3");
        vm.prank(s3);
        uint256 g2 = gasleft();
        rail.register("gasprobe");
        console.log("register gas:", g2 - gasleft());
    }

    // ------------------------------------------------------------------
    // Fuzz
    // ------------------------------------------------------------------

    function testFuzz_donate_conservesValue(uint96 amount, uint16 bps) public {
        amount = uint96(bound(amount, 1, 1_000 ether));
        bps = uint16(bound(bps, 0, rail.MAX_FEE_BPS()));

        vm.prank(owner);
        rail.setFee(bps, feeSink);

        vm.deal(donor, amount);
        vm.prank(donor);
        rail.donate{value: amount}(streamer, "f", "f");

        assertEq(streamer.balance + feeSink.balance, amount, "value must be fully forwarded");
        assertEq(address(rail).balance, 0);
    }
}
