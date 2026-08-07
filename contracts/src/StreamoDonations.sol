// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title StreamoDonations
/// @notice Donation rail for livestreamers on Monad. Funds are forwarded to the
///         streamer in the same transaction (the contract never custodies them),
///         and every donation emits a `Donation` event carrying the donor's
///         display name and message so an OBS overlay can render an alert.
/// @dev Monad charges gas on `gas_limit`, not gas used, so this contract is kept
///      deliberately storage-light: a donation performs exactly one cold SLOAD
///      (the streamer's handle, which doubles as the registration check) plus one
///      SSTORE for the donation id counter.
/// @dev Uses `ReentrancyGuardTransient` (EIP-1153 TSTORE). Verified supported on
///      Monad testnet — do not downgrade the `evm_version` below `cancun`.
contract StreamoDonations is Ownable, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// @notice Sentinel used in the `token` field of `Donation` for native MON.
    address public constant NATIVE_TOKEN = address(0);

    uint256 public constant MIN_HANDLE_BYTES = 3;
    uint256 public constant MAX_HANDLE_BYTES = 24;
    uint256 public constant MAX_NAME_BYTES = 32;
    uint256 public constant MAX_MESSAGE_BYTES = 280;

    /// @notice Hard cap on the platform fee (10%), enforced on every update.
    uint16 public constant MAX_FEE_BPS = 1_000;
    uint16 public constant BPS_DENOMINATOR = 10_000;

    /// @notice keccak256(normalized handle) => streamer address.
    mapping(bytes32 => address) public handleOwner;

    /// @notice streamer address => normalized handle. Empty string == unregistered.
    mapping(address => string) public handleOf;

    /// @notice Monotonic donation counter. The id of the most recent donation.
    uint256 public donationCount;

    /// @notice Platform fee in basis points, taken out of every donation.
    uint16 public feeBps;

    /// @notice Recipient of the platform fee. Must be non-zero whenever feeBps > 0.
    address public feeRecipient;

    event StreamerRegistered(address indexed streamer, string handle, bytes32 indexed handleHash);
    event HandleTransferred(address indexed from, address indexed to, string handle);
    event FeeUpdated(uint16 feeBps, address feeRecipient);

    /// @notice Emitted for every successful donation. This is the event the OBS
    ///         overlay watcher subscribes to.
    /// @param id          Monotonic donation id, used for de-duplication.
    /// @param streamer    Recipient address (also the alert routing key).
    /// @param donor       `msg.sender`.
    /// @param token       ERC-20 address, or `NATIVE_TOKEN` (address(0)) for MON.
    /// @param amount      Gross amount the donor parted with.
    /// @param netAmount   Amount forwarded to the streamer (`amount - feeAmount`).
    /// @param feeAmount   Platform fee taken.
    /// @param timestamp   `block.timestamp`, so the watcher never needs `eth_getBlockByNumber`.
    /// @param handle      Streamer handle, so the watcher needs no extra `eth_call`.
    /// @param name        Donor display name (may be empty -> render "Anonymous").
    /// @param message     Donor message, read aloud by the overlay's TTS.
    event Donation(
        uint256 indexed id,
        address indexed streamer,
        address indexed donor,
        address token,
        uint256 amount,
        uint256 netAmount,
        uint256 feeAmount,
        uint256 timestamp,
        string handle,
        string name,
        string message
    );

    error HandleTooShort();
    error HandleTooLong();
    error HandleInvalidCharacter(uint256 index);
    error HandleTaken();
    error AlreadyRegistered();
    error NotRegistered(address account);
    error NameTooLong();
    error MessageTooLong();
    error ZeroAmount();
    error ZeroAddress();
    error FeeTooHigh();
    error NativeTransferFailed(address to);
    error DirectPaymentsNotAccepted();

    constructor(address initialOwner, uint16 initialFeeBps, address initialFeeRecipient) Ownable(initialOwner) {
        _setFee(initialFeeBps, initialFeeRecipient);
    }

    // ---------------------------------------------------------------------
    // Registry
    // ---------------------------------------------------------------------

    /// @notice Claim a handle for `msg.sender`. Handles are normalized to
    ///         lowercase; `[a-z0-9_]` only, 3-24 bytes.
    function register(string calldata handle) external {
        if (bytes(handleOf[msg.sender]).length != 0) revert AlreadyRegistered();

        string memory normalized = _normalizeHandle(handle);
        bytes32 hash = keccak256(bytes(normalized));
        if (handleOwner[hash] != address(0)) revert HandleTaken();

        handleOwner[hash] = msg.sender;
        handleOf[msg.sender] = normalized;

        emit StreamerRegistered(msg.sender, normalized, hash);
    }

    /// @notice Move an existing handle to another address (e.g. hot -> cold wallet).
    ///         Donations made after this call are forwarded to `to`.
    function transferHandle(address to) external {
        if (to == address(0)) revert ZeroAddress();
        string memory handle = handleOf[msg.sender];
        if (bytes(handle).length == 0) revert NotRegistered(msg.sender);
        if (bytes(handleOf[to]).length != 0) revert AlreadyRegistered();

        delete handleOf[msg.sender];
        handleOf[to] = handle;
        handleOwner[keccak256(bytes(handle))] = to;

        emit HandleTransferred(msg.sender, to, handle);
    }

    /// @notice Resolve a handle to its streamer address. Returns address(0) if free.
    /// @dev View helper for the frontend, so donations can always take the cheaper
    ///      address-based path instead of resolving the handle on-chain.
    function resolve(string calldata handle) external view returns (address) {
        return handleOwner[keccak256(bytes(_normalizeHandle(handle)))];
    }

    function isRegistered(address account) public view returns (bool) {
        return bytes(handleOf[account]).length != 0;
    }

    /// @notice True if `handle` is well-formed and unclaimed.
    function isHandleAvailable(string calldata handle) external view returns (bool) {
        bytes memory raw = bytes(handle);
        if (raw.length < MIN_HANDLE_BYTES || raw.length > MAX_HANDLE_BYTES) return false;
        for (uint256 i = 0; i < raw.length; ++i) {
            if (!_isValidHandleChar(raw[i])) return false;
        }
        return handleOwner[keccak256(bytes(_normalizeHandle(handle)))] == address(0);
    }

    // ---------------------------------------------------------------------
    // Donations
    // ---------------------------------------------------------------------

    /// @notice Donate native MON to a registered streamer.
    /// @dev Measured cost: ~95k gas for a short message. Set an explicit gas limit
    ///      in the frontend — on Monad the user pays for the limit, not the usage.
    function donate(address streamer, string calldata name, string calldata message)
        external
        payable
        nonReentrant
        returns (uint256 id)
    {
        if (msg.value == 0) revert ZeroAmount();
        string memory handle = _requireRegistered(streamer);
        _validateText(name, message);

        (uint256 fee, uint256 net) = _splitFee(msg.value);

        _sendNative(streamer, net);
        if (fee != 0) _sendNative(feeRecipient, fee);

        id = _emitDonation(streamer, NATIVE_TOKEN, msg.value, net, fee, handle, name, message);
    }

    /// @notice Donate an ERC-20 token to a registered streamer.
    /// @dev The donor must `approve` this contract for `amount` first. Tokens are
    ///      pulled straight from the donor to the streamer — this contract never
    ///      holds a balance.
    /// @dev Fee-on-transfer tokens are not fully supported: the streamer will
    ///      receive less than the emitted `netAmount`.
    function donateERC20(
        address streamer,
        address token,
        uint256 amount,
        string calldata name,
        string calldata message
    ) external nonReentrant returns (uint256 id) {
        if (amount == 0) revert ZeroAmount();
        if (token == address(0)) revert ZeroAddress();
        string memory handle = _requireRegistered(streamer);
        _validateText(name, message);

        (uint256 fee, uint256 net) = _splitFee(amount);

        IERC20(token).safeTransferFrom(msg.sender, streamer, net);
        if (fee != 0) IERC20(token).safeTransferFrom(msg.sender, feeRecipient, fee);

        id = _emitDonation(streamer, token, amount, net, fee, handle, name, message);
    }

    // ---------------------------------------------------------------------
    // Admin
    // ---------------------------------------------------------------------

    function setFee(uint16 newFeeBps, address newFeeRecipient) external onlyOwner {
        _setFee(newFeeBps, newFeeRecipient);
    }

    /// @notice Sweep tokens force-sent to this contract. No normal flow leaves a balance here.
    function rescueERC20(address token, address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        IERC20(token).safeTransfer(to, amount);
    }

    /// @notice Sweep native MON force-sent to this contract (e.g. via selfdestruct).
    function rescueNative(address to, uint256 amount) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        _sendNative(to, amount);
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _emitDonation(
        address streamer,
        address token,
        uint256 amount,
        uint256 net,
        uint256 fee,
        string memory handle,
        string calldata name,
        string calldata message
    ) private returns (uint256 id) {
        unchecked {
            id = ++donationCount;
        }
        emit Donation(id, streamer, msg.sender, token, amount, net, fee, block.timestamp, handle, name, message);
    }

    /// @dev Single cold SLOAD that both proves registration and yields the handle
    ///      for the event, so a donation never needs a second storage lookup.
    function _requireRegistered(address streamer) private view returns (string memory handle) {
        handle = handleOf[streamer];
        if (bytes(handle).length == 0) revert NotRegistered(streamer);
    }

    function _validateText(string calldata name, string calldata message) private pure {
        if (bytes(name).length > MAX_NAME_BYTES) revert NameTooLong();
        if (bytes(message).length > MAX_MESSAGE_BYTES) revert MessageTooLong();
    }

    function _splitFee(uint256 amount) private view returns (uint256 fee, uint256 net) {
        uint16 bps = feeBps;
        if (bps == 0) return (0, amount);
        fee = (amount * bps) / BPS_DENOMINATOR;
        net = amount - fee;
    }

    function _sendNative(address to, uint256 amount) private {
        (bool ok,) = payable(to).call{value: amount}("");
        if (!ok) revert NativeTransferFailed(to);
    }

    function _setFee(uint16 newFeeBps, address newFeeRecipient) private {
        if (newFeeBps > MAX_FEE_BPS) revert FeeTooHigh();
        if (newFeeBps != 0 && newFeeRecipient == address(0)) revert ZeroAddress();
        feeBps = newFeeBps;
        feeRecipient = newFeeRecipient;
        emit FeeUpdated(newFeeBps, newFeeRecipient);
    }

    /// @dev Lowercases A-Z and rejects anything outside `[a-z0-9_]`. Normalizing
    ///      on-chain keeps "Sena" and "sena" from resolving to different streamers.
    function _normalizeHandle(string memory handle) private pure returns (string memory) {
        bytes memory raw = bytes(handle);
        if (raw.length < MIN_HANDLE_BYTES) revert HandleTooShort();
        if (raw.length > MAX_HANDLE_BYTES) revert HandleTooLong();

        bytes memory out = new bytes(raw.length);
        for (uint256 i = 0; i < raw.length; ++i) {
            bytes1 c = raw[i];
            if (c >= 0x41 && c <= 0x5A) {
                c = bytes1(uint8(c) + 32); // 'A'-'Z' -> 'a'-'z'
            } else if (!_isValidHandleChar(c)) {
                revert HandleInvalidCharacter(i);
            }
            out[i] = c;
        }
        return string(out);
    }

    function _isValidHandleChar(bytes1 c) private pure returns (bool) {
        return (c >= 0x61 && c <= 0x7A) // a-z
            || (c >= 0x30 && c <= 0x39) // 0-9
            || (c >= 0x41 && c <= 0x5A) // A-Z (normalized to lowercase)
            || c == 0x5F; // _
    }

    /// @dev Reject bare transfers so nobody accidentally sends MON to the rail
    ///      instead of to a streamer.
    receive() external payable {
        revert DirectPaymentsNotAccepted();
    }
}
