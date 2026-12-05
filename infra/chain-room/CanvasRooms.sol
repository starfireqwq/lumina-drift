// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Optional room membership and checkpoint registry for off-chain canvas sessions.
contract CanvasRooms {
    mapping(bytes32 roomId => address creator) public creators;
    mapping(bytes32 roomId => mapping(address member => bool allowed)) public members;

    event RoomCreated(bytes32 indexed roomId, address indexed creator);
    event MemberAdded(bytes32 indexed roomId, address indexed member);
    event CheckpointPublished(bytes32 indexed roomId, address indexed author, bytes32 digest);

    error RoomAlreadyExists();
    error MemberRequired();
    error InvalidMember();
    error InvalidDigest();

    function createRoom(bytes32 salt) external returns (bytes32 roomId) {
        roomId = keccak256(abi.encode(msg.sender, salt));
        if (creators[roomId] != address(0)) revert RoomAlreadyExists();

        creators[roomId] = msg.sender;
        members[roomId][msg.sender] = true;
        emit RoomCreated(roomId, msg.sender);
    }

    /// @notice Every member can invite another member, including after the creator goes offline.
    function addMember(bytes32 roomId, address member) external {
        if (!members[roomId][msg.sender]) revert MemberRequired();
        if (member == address(0)) revert InvalidMember();
        if (members[roomId][member]) return;

        members[roomId][member] = true;
        emit MemberAdded(roomId, member);
    }

    /// @notice Records one member's snapshot digest without choosing a canonical snapshot.
    function publishCheckpoint(bytes32 roomId, bytes32 digest) external {
        if (!members[roomId][msg.sender]) revert MemberRequired();
        if (digest == bytes32(0)) revert InvalidDigest();

        emit CheckpointPublished(roomId, msg.sender, digest);
    }
}
